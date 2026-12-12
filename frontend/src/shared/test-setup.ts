import "@testing-library/jest-dom/vitest";

// Тесты не должны ходить в сеть: Supabase-клиент строится на placeholder.supabase.co, и каждый
// реальный fetch ждёт таймаут DNS по 3–4 секунды. Под параллельным прогоном это выбивает тесты
// в таймаут — файл зелёный поодиночке и красный в общем прогоне.
globalThis.fetch = (() =>
  Promise.reject(new TypeError("fetch failed"))) as typeof fetch;

// Suppress unhandled rejections from Supabase client initialization in tests
// that mock supabase.rpc but still trigger auth/realtime fetch attempts.
process.on("unhandledRejection", (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  if (msg.includes("fetch") || msg.includes("placeholder.supabase.co")) {
    return; // swallow
  }
  console.warn("[unhandledRejection]", reason);
});
