package repository

import (
	"encoding/json"
	"testing"
)

func TestMarkOptional(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		args []Arg
		dflt int
		want []bool
	}{
		{"без дефолтов", []Arg{{Name: "a", Mode: "i"}}, 0, []bool{false}},
		{"последний входной", []Arg{{Name: "a", Mode: "i"}, {Name: "b", Mode: "i"}}, 1, []bool{false, true}},
		{"два последних", []Arg{{Name: "a", Mode: "i"}, {Name: "b", Mode: "i"}, {Name: "c", Mode: "i"}}, 2, []bool{false, true, true}},
		{"OUT не считается входным", []Arg{{Name: "a", Mode: "i"}, {Name: "o", Mode: "o"}}, 1, []bool{true, false}},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			markOptional(tt.args, tt.dflt)
			for i, want := range tt.want {
				if tt.args[i].Optional != want {
					t.Errorf("arg %s: Optional=%v, хотим %v", tt.args[i].Name, tt.args[i].Optional, want)
				}
			}
		})
	}
}

func TestBindValue(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name    string
		typ     string
		raw     string
		want    any
		wantErr bool
	}{
		{"null", "uuid", "null", nil, false},
		{"пусто", "text", "", nil, false},
		{"строка", "text", `"AES"`, "AES", false},
		{"строка с экранированием", "text", `"a\"b"`, `a"b`, false},
		{"число как текст", "integer", "30", "30", false},
		{"bool", "boolean", "true", "true", false},
		{"jsonb остаётся JSON'ом", "jsonb", `{"a":1}`, `{"a":1}`, false},
		{"массив из JSON", "text[]", `["a","b"]`, `{"a","b"}`, false},
		{"массив чисел", "integer[]", `[1,2]`, `{1,2}`, false},
		{"массив с NULL", "integer[]", `[1,null]`, `{1,NULL}`, false},
		{"массив строкой", "text[]", `"{a,b}"`, `{a,b}`, false},
		{"экранирование кавычки в массиве", "text[]", `["a\"b"]`, `{"a\"b"}`, false},
		{"объект вместо скаляра", "uuid", `{"a":1}`, nil, true},
		{"битый массив", "text[]", `["a"`, nil, true},
	}
	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			got, err := bindValue(tt.typ, json.RawMessage(tt.raw))
			if tt.wantErr {
				if err == nil {
					t.Fatalf("ожидалась ошибка, получили %v", got)
				}
				return
			}
			if err != nil {
				t.Fatalf("неожиданная ошибка: %v", err)
			}
			if got != tt.want {
				t.Fatalf("значение = %#v, хотим %#v", got, tt.want)
			}
		})
	}
}

func sig(input ...Arg) *Signature {
	for i := range input {
		if input[i].Mode == "" {
			input[i].Mode = "i"
		}
	}
	return &Signature{Args: input}
}

func TestRender(t *testing.T) {
	t.Parallel()
	args := map[string]json.RawMessage{"p_name": json.RawMessage(`"AES"`), "p_seed": json.RawMessage("true")}

	scalar := sig(Arg{Name: "p_name", Type: "text"}, Arg{Name: "p_seed", Type: "boolean"})
	sqlText, values, err := render("create_server_with_bosses", scalar, args)
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	if want := `"create_server_with_bosses"("p_name" := $1::text, "p_seed" := $2::boolean)`; !contains(sqlText, want) {
		t.Errorf("вызов собран неверно: %s", sqlText)
	}
	if len(values) != 2 || values[0] != "AES" || values[1] != "true" {
		t.Errorf("значения собраны неверно: %#v", values)
	}

	rows := &Signature{RetSet: true, Args: []Arg{{Name: "p_name", Type: "text"}}}
	sqlText, _, err = render("get_leaderboard", rows, map[string]json.RawMessage{"p_name": json.RawMessage(`"a"`)})
	if err != nil {
		t.Fatalf("render строк: %v", err)
	}
	if !contains(sqlText, "jsonb_agg(to_jsonb(r))") || !contains(sqlText, "'[]'::jsonb") {
		t.Errorf("для набора строк ожидаем jsonb_agg с пустым массивом: %s", sqlText)
	}

	scalarSet := &Signature{RetSet: true, RetType: "text", Args: []Arg{{Name: "p_name", Type: "text"}}}
	sqlText, _, err = render("list_names", scalarSet, map[string]json.RawMessage{"p_name": json.RawMessage(`"a"`)})
	if err != nil {
		t.Fatalf("render скалярного набора: %v", err)
	}
	if !contains(sqlText, "jsonb_agg(v)") {
		t.Errorf("для SETOF скаляра ожидаем jsonb_agg по значению: %s", sqlText)
	}
}

func TestRenderRejectsUnknownAndMissing(t *testing.T) {
	t.Parallel()
	s := sig(Arg{Name: "p_id", Type: "uuid"})
	if _, _, err := render("fn", s, map[string]json.RawMessage{"other": json.RawMessage("1")}); err == nil {
		t.Error("неизвестный параметр принят")
	}
	if _, _, err := render("fn", s, map[string]json.RawMessage{}); err == nil {
		t.Error("обязательный параметр пропущен")
	}
}

func TestFits(t *testing.T) {
	t.Parallel()
	s := &Signature{Args: []Arg{{Name: "a", Type: "text", Mode: "i"}, {Name: "b", Type: "int", Mode: "i", Optional: true}}}
	if !fits(s, map[string]json.RawMessage{"a": json.RawMessage(`"x"`)}) {
		t.Error("пропущенный необязательный параметр отвергнут")
	}
	if fits(s, map[string]json.RawMessage{"b": json.RawMessage("1")}) {
		t.Error("принят вызов без обязательного параметра")
	}
	if !fits(s, map[string]json.RawMessage{"a": json.RawMessage(`"x"`), "b": json.RawMessage("1")}) {
		t.Error("отвергнут полный набор")
	}
}

func TestOutArgsNotRendered(t *testing.T) {
	t.Parallel()
	s := &Signature{Args: []Arg{{Name: "p_id", Type: "uuid", Mode: "i"}, {Name: "result", Type: "text", Mode: "o"}}}
	sqlText, values, err := render("fn", s, map[string]json.RawMessage{"p_id": json.RawMessage(`"1"`), "result": json.RawMessage(`"x"`)})
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	if contains(sqlText, "result :=") {
		t.Errorf("OUT-параметр попал в вызов: %s", sqlText)
	}
	if len(values) != 1 {
		t.Errorf("значений %d, хотим 1", len(values))
	}
}

func TestScalarType(t *testing.T) {
	t.Parallel()
	for _, ty := range []string{"text", "uuid", "integer", "void", "jsonb"} {
		if !scalarType(ty) {
			t.Errorf("%s не считается скаляром", ty)
		}
	}
	if scalarType("record") {
		t.Error("record считается скаляром")
	}
}

func contains(haystack, needle string) bool {
	return len(needle) > 0 && len(haystack) >= len(needle) && indexOf(haystack, needle) >= 0
}

func indexOf(haystack, needle string) int {
	for i := 0; i+len(needle) <= len(haystack); i++ {
		if haystack[i:i+len(needle)] == needle {
			return i
		}
	}
	return -1
}

func TestCountDefaults(t *testing.T) {
	t.Parallel()
	// строки ровно в том виде, в котором их отдаёт pg_get_function_arguments
	tests := []struct {
		args string
		want int
	}{
		{"", 0},
		{"p_id text", 0},
		{"p_a text, p_b integer DEFAULT 7, p_seed boolean DEFAULT true", 2},
		{"p_server_id text DEFAULT NULL::text", 1},
		{"p_id text, OUT v_name text, OUT v_owner text", 0},
		{"p_when timestamp with time zone DEFAULT now()", 1},
		{"p_name text DEFAULT 'DEFAULT'::text", 1},
		{"p_list text[] DEFAULT ARRAY['a','b']", 1},
		{"p_tags text[], p_id uuid, p_amount numeric", 0},
		{"p_a text, p_b integer DEFAULT 7", 1},
	}
	for _, tt := range tests {
		if got := countDefaults(tt.args); got != tt.want {
			t.Errorf("countDefaults(%q) = %d, хотим %d", tt.args, got, tt.want)
		}
	}
}

// RETURNS TABLE помечает выходные колонки режимом 't' — они не участвуют в вызове.
func TestTableModeArgsAreNotInputs(t *testing.T) {
	t.Parallel()
	sig := &Signature{
		RetSet: true,
		Args: []Arg{
			{Name: "p_server_id", Type: "text", Mode: "i"},
			{Name: "member_id", Type: "text", Mode: "t"},
			{Name: "nickname", Type: "text", Mode: "t"},
		},
	}
	sqlText, values, err := render("get_server_members", sig, map[string]json.RawMessage{"p_server_id": json.RawMessage(`"aes"`)})
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	if len(values) != 1 {
		t.Errorf("значений %d, хотим 1", len(values))
	}
	if contains(sqlText, "member_id :=") || contains(sqlText, "nickname :=") {
		t.Errorf("выходные колонки попали в вызов: %s", sqlText)
	}
	if !fits(sig, map[string]json.RawMessage{"p_server_id": json.RawMessage(`"aes"`)}) {
		t.Error("вызов с одним входным параметром отвергнут")
	}
	if fits(sig, map[string]json.RawMessage{"member_id": json.RawMessage(`"m"`)}) {
		t.Error("выходная колонка принята как параметр")
	}
}
