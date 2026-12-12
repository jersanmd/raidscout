package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrNotFound      = errors.New("функция не найдена")
	ErrAmbiguous     = errors.New("неоднозначная перегрузка функции")
	ErrInvalidArgs   = errors.New("неподходящие аргументы")
	ErrRoleForbidden = errors.New("роль из токена недопустима")
)

type Arg struct {
	Name     string
	Type     string
	Mode     string // i | o | b | v | d
	Optional bool
}

type Signature struct {
	OID     uint32
	RetSet  bool
	RetType string
	Args    []Arg
}

type DBError struct {
	Code    string
	Message string
	Details string
	Hint    string
}

func (e *DBError) Error() string { return fmt.Sprintf("postgres %s: %s", e.Code, e.Message) }

type Postgres struct {
	pool *pgxpool.Pool

	mu    sync.Mutex
	cache map[string]*sigEntry
	ttl   time.Duration
}

type sigEntry struct {
	sigs []*Signature
	at   time.Time
}

var callRoles = map[string]bool{"anon": true, "authenticated": true, "service_role": true}

func New(ctx context.Context, url string, maxConns int32) (*Postgres, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, fmt.Errorf("DATABASE_URL: %w", err)
	}
	cfg.MaxConns = maxConns
	cfg.ConnConfig.RuntimeParams["client_min_messages"] = "warning"

	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	pingCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := pool.Ping(pingCtx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("база не отвечает: %w", err)
	}
	return &Postgres{pool: pool, cache: map[string]*sigEntry{}, ttl: 5 * time.Minute}, nil
}

func (p *Postgres) Health(ctx context.Context) error { return p.pool.Ping(ctx) }

func (p *Postgres) Close() { p.pool.Close() }

// Call дёргает public-функцию так же, как PostgREST: роль и claim'ы ставятся на транзакцию,
// поэтому решает RLS, а не код на Go.
func (p *Postgres) Call(ctx context.Context, fn, role string, claims json.RawMessage, args map[string]json.RawMessage) (json.RawMessage, error) {
	if !callRoles[role] {
		return nil, fmt.Errorf("%w: %s", ErrRoleForbidden, role)
	}

	sigs, err := p.signatures(ctx, fn)
	if err != nil {
		return nil, err
	}
	sig, err := pick(sigs, fn, args)
	if err != nil {
		return nil, err
	}
	sqlText, values, err := render(fn, sig, args)
	if err != nil {
		return nil, err
	}

	tx, err := p.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `select set_config('request.jwt.claims', $1, true)`, string(claims)); err != nil {
		return nil, mapPgError(err)
	}
	// Роль берётся из проверенного токена и только из callRoles: иначе set local role
	// стал бы повышением прав.
	if _, err := tx.Exec(ctx, "set local role "+pgx.Identifier{role}.Sanitize()); err != nil {
		return nil, mapPgError(err)
	}

	var out []byte
	if err := tx.QueryRow(ctx, sqlText, values...).Scan(&out); err != nil {
		return nil, mapPgError(err)
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, mapPgError(err)
	}
	if len(out) == 0 {
		return json.RawMessage("null"), nil
	}
	return json.RawMessage(out), nil
}

const signatureSQL = `
select p.oid,
       pg_get_function_arguments(p.oid),
       p.proretset,
       format_type(p.prorettype, null),
       typs.i::int,
       coalesce(p.proargnames[typs.i], ''),
       coalesce(p.proargmodes[typs.i]::text, 'i'),
       format_type(typs.t, null)
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
left join lateral unnest(coalesce(p.proallargtypes, p.proargtypes::oid[])) with ordinality as typs(t, i) on true
where n.nspname = 'public' and p.proname = $1
order by p.oid, typs.i`

// countDefaults: proargdefaults имеет тип pg_node_tree, а не массив, поэтому число
// параметров со значением по умолчанию считается по тексту pg_get_function_arguments.
func countDefaults(args string) int {
	n := 0
	depth := 0
	inDouble, inSingle := false, false
	start := 0

	partHasDefault := func(part string) bool {
		d := 0
		var token []rune
		check := func() bool {
			if strings.EqualFold(strings.TrimSpace(string(token)), "default") {
				return true
			}
			token = token[:0]
			return false
		}
		for _, r := range part {
			switch {
			case d == 0 && (r == ' ' || r == '\t' || r == '\n'):
				if check() {
					return true
				}
			case r == '(' || r == '[':
				d++
				token = append(token, r)
			case r == ')' || r == ']':
				d--
				token = append(token, r)
			default:
				token = append(token, r)
			}
		}
		return check()
	}

	for i, r := range args {
		switch {
		case r == '"' && !inSingle:
			inDouble = !inDouble
		case r == '\'' && !inDouble:
			inSingle = !inSingle
		case !inDouble && !inSingle && (r == '(' || r == '['):
			depth++
		case !inDouble && !inSingle && (r == ')' || r == ']'):
			depth--
		case !inDouble && !inSingle && r == ',' && depth == 0:
			if partHasDefault(args[start:i]) {
				n++
			}
			start = i + 1
		}
	}
	if strings.TrimSpace(args[start:]) != "" && partHasDefault(args[start:]) {
		n++
	}
	return n
}

func (p *Postgres) signatures(ctx context.Context, fn string) ([]*Signature, error) {
	p.mu.Lock()
	if e, ok := p.cache[fn]; ok && time.Since(e.at) < p.ttl {
		p.mu.Unlock()
		return e.sigs, nil
	}
	p.mu.Unlock()

	rows, err := p.pool.Query(ctx, signatureSQL, fn)
	if err != nil {
		return nil, mapPgError(err)
	}
	defer rows.Close()

	type acc struct {
		sig  *Signature
		dflt int
		args []Arg
	}

	var order []uint32
	byOID := map[uint32]*acc{}

	for rows.Next() {
		var (
			oid     uint32
			argText string
			retSet  bool
			retType string
			ord     *int32
			name    *string
			mode    *string
			typ     *string
		)
		if err := rows.Scan(&oid, &argText, &retSet, &retType, &ord, &name, &mode, &typ); err != nil {
			return nil, mapPgError(err)
		}
		a, seen := byOID[oid]
		if !seen {
			a = &acc{sig: &Signature{OID: oid, RetSet: retSet, RetType: retType}, dflt: countDefaults(argText)}
			byOID[oid] = a
			order = append(order, oid)
		}
		if ord != nil {
			a.args = append(a.args, Arg{Name: deref(name), Type: deref(typ), Mode: deref(mode)})
		}
	}
	if err := rows.Err(); err != nil {
		return nil, mapPgError(err)
	}
	if len(order) == 0 {
		return nil, fmt.Errorf("%w: %s", ErrNotFound, fn)
	}

	out := make([]*Signature, 0, len(order))
	for _, oid := range order {
		a := byOID[oid]
		markOptional(a.args, a.dflt)
		a.sig.Args = a.args
		out = append(out, a.sig)
	}

	p.mu.Lock()
	p.cache[fn] = &sigEntry{sigs: out, at: time.Now()}
	p.mu.Unlock()

	return out, nil
}

// markOptional: значения по умолчанию в Postgres всегда идут последними среди входных
// параметров, поэтому помечаем последних dflt из них.
func markOptional(args []Arg, dflt int) {
	if dflt <= 0 {
		return
	}
	left := dflt
	for i := len(args) - 1; i >= 0 && left > 0; i-- {
		if isInput(args[i].Mode) {
			args[i].Optional = true
			left--
		}
	}
}

func isInput(mode string) bool {
	switch mode {
	case "i", "b", "v":
		return true
	}
	return false
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func pick(sigs []*Signature, fn string, args map[string]json.RawMessage) (*Signature, error) {
	var matches []*Signature
	for _, sig := range sigs {
		if fits(sig, args) {
			matches = append(matches, sig)
		}
	}
	switch len(matches) {
	case 0:
		return nil, fmt.Errorf("%w: для %s нет перегрузки под аргументы (%s)", ErrInvalidArgs, fn, argNames(args))
	case 1:
		return matches[0], nil
	default:
		return nil, fmt.Errorf("%w: %s подходит под %d перегрузки", ErrAmbiguous, fn, len(matches))
	}
}

func fits(sig *Signature, args map[string]json.RawMessage) bool {
	names := map[string]bool{}
	for _, a := range sig.Args {
		if isInput(a.Mode) {
			names[a.Name] = true
		}
	}
	for k := range args {
		if !names[k] {
			return false
		}
	}
	for _, a := range sig.Args {
		if !isInput(a.Mode) || a.Optional {
			continue
		}
		if _, ok := args[a.Name]; !ok {
			return false
		}
	}
	return true
}

func render(fn string, sig *Signature, args map[string]json.RawMessage) (string, []any, error) {
	var (
		named  []string
		values []any
	)
	for _, a := range sig.Args {
		if !isInput(a.Mode) {
			continue
		}
		raw, ok := args[a.Name]
		if !ok {
			if a.Optional {
				continue
			}
			return "", nil, fmt.Errorf("%w: не передан обязательный параметр %s", ErrInvalidArgs, a.Name)
		}
		v, err := bindValue(a.Type, raw)
		if err != nil {
			return "", nil, fmt.Errorf("%w: %s: %v", ErrInvalidArgs, a.Name, err)
		}
		values = append(values, v)
		named = append(named, fmt.Sprintf("%s := $%d::%s", pgx.Identifier{a.Name}.Sanitize(), len(values), a.Type))
	}

	call := fmt.Sprintf("public.%s(%s)", pgx.Identifier{fn}.Sanitize(), strings.Join(named, ", "))
	switch {
	case sig.RetSet && !scalarType(sig.RetType):
		return fmt.Sprintf("with r as (select * from %s) select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) from r", call), values, nil
	case sig.RetSet:
		return fmt.Sprintf("select coalesce(jsonb_agg(v), '[]'::jsonb) from (select %s as v) t", call), values, nil
	default:
		if strings.EqualFold(sig.RetType, "void") {
			// to_jsonb от void даёт "" — фронт же ждёт null, как от PostgREST
			return fmt.Sprintf("select 'null'::jsonb from (select %s as v) t", call), values, nil
		}
		return fmt.Sprintf("select coalesce(to_jsonb(v), 'null'::jsonb) from (select %s as v) t", call), values, nil
	}
}

var scalars = map[string]bool{
	"integer": true, "bigint": true, "smallint": true, "numeric": true, "real": true,
	"double precision": true, "boolean": true, "text": true, "uuid": true, "date": true,
	"timestamp with time zone": true, "timestamp without time zone": true, "void": true,
	"json": true, "jsonb": true, "character varying": true,
}

func scalarType(t string) bool { return scalars[strings.ToLower(t)] }

func bindValue(typ string, raw json.RawMessage) (any, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return nil, nil
	}
	if strings.HasSuffix(typ, "[]") {
		return pgArray(trimmed)
	}
	switch strings.ToLower(typ) {
	case "json", "jsonb":
		return trimmed, nil
	}
	switch trimmed[0] {
	case '"':
		var s string
		if err := json.Unmarshal([]byte(trimmed), &s); err != nil {
			return nil, err
		}
		return s, nil
	case '{', '[':
		return nil, fmt.Errorf("нужен %s, передана структура", typ)
	default:
		return trimmed, nil
	}
}

func pgArray(trimmed string) (string, error) {
	if strings.HasPrefix(trimmed, `"`) {
		var s string
		if err := json.Unmarshal([]byte(trimmed), &s); err != nil {
			return "", err
		}
		return s, nil
	}
	var items []json.RawMessage
	if err := json.Unmarshal([]byte(trimmed), &items); err != nil {
		return "", fmt.Errorf("ожидается массив: %v", err)
	}
	parts := make([]string, 0, len(items))
	for _, it := range items {
		var v any
		if err := json.Unmarshal(it, &v); err != nil {
			return "", err
		}
		switch t := v.(type) {
		case nil:
			parts = append(parts, "NULL")
		case string:
			parts = append(parts, quoteArrayElement(t))
		case bool:
			parts = append(parts, strconv.FormatBool(t))
		case float64:
			parts = append(parts, strconv.FormatFloat(t, 'f', -1, 64))
		default:
			return "", fmt.Errorf("элемент массива должен быть скаляром, получено %T", v)
		}
	}
	return "{" + strings.Join(parts, ",") + "}", nil
}

var arrayEscaper = strings.NewReplacer(`\`, `\\`, `"`, `\"`)

func quoteArrayElement(s string) string { return `"` + arrayEscaper.Replace(s) + `"` }

func argNames(args map[string]json.RawMessage) string {
	names := make([]string, 0, len(args))
	for k := range args {
		names = append(names, k)
	}
	sort.Strings(names)
	return strings.Join(names, ", ")
}

func mapPgError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return &DBError{Code: pgErr.Code, Message: pgErr.Message, Details: pgErr.Detail, Hint: pgErr.Hint}
	}
	return err
}
