// Обезличивание снимков витрины для скриншотов справки: люди → выдуманные имена, телефоны → 0XX…,
// логины → «менеджер N». Филиалы, устройства, статусы и суммы остаются как есть.
const PERSON_KEYS = new Set([
  "master", "engineer", "master_name", "display_name", "who", "tg", "line", "manager", "crm_engineer",
  "engineers", "engineers_matched", "client_name", "author", "noted_by", "created_by", "updated_by",
  "master_key", "name_crm", "client", "contact_name", "accepted_by", "issued_by", "label",
]);
const LOGIN_KEYS = new Set(["noted_by", "created_by", "updated_by", "manager", "login", "by"]);
const FIRST = ["Олег", "Ирина", "Максим", "Анна", "Сергей", "Марина", "Павел", "Ольга", "Андрей", "Наталья", "Виктор", "Юлия", "Роман", "Елена", "Дмитрий", "Светлана", "Артём", "Татьяна", "Богдан", "Алла"];
const LAST = ["Демченко", "Коваль", "Мельник", "Бондаренко", "Ткачук", "Кравец", "Шевчук", "Поляков", "Руденко", "Савчук", "Литвин", "Гончар", "Марченко", "Олейник", "Климов", "Зайченко", "Лысенко", "Остапчук", "Федорук", "Яременко"];
// не люди: филиалы и служебные слова (встречаются в тех же полях, например label)
const KEEP = new Set(["Каретный", "Сегедская", "Левитан", "Левитана", "Удалённо", "Удаленно", "Буфер", "Склад", "Все"]);
const CYR = /^[А-ЯЁІЇЄҐ][а-яёіїєґ'’ʼ-]+(\s+[А-ЯЁІЇЄҐ][а-яёіїєґ'’ʼ.-]+){0,2}$/;

export function makeAnonymizer() {
  const names = new Map(); // настоящее → выдуманное
  const logins = new Map();
  let n = 0;
  let re = null;
  let reSize = -1;
  const fake = (real) => {
    if (!names.has(real)) {
      const i = n++;
      const parts = real.trim().split(/\s+/);
      names.set(real, parts.length === 1 ? LAST[i % LAST.length] : `${LAST[i % LAST.length]} ${FIRST[(i * 7) % FIRST.length]}`);
    }
    return names.get(real);
  };
  const fakeLogin = (real) => {
    if (!logins.has(real)) logins.set(real, `manager${logins.size + 1}`);
    return logins.get(real);
  };
  const isLogin = (v) => /^[a-z][a-z0-9_.-]{2,}$/i.test(v) && !/^(admin|demo|null|true|false)$/i.test(v);

  // 1) собрать людей из известных полей
  function collect(x, key) {
    if (Array.isArray(x)) return x.forEach((v) => collect(v, key));
    if (x && typeof x === "object") return Object.entries(x).forEach(([k, v]) => collect(v, k));
    if (typeof x !== "string" || !key) return;
    const v = x.trim();
    const nm = v.replace(/\s*\+?\d[\d\s()-]{6,}$/, "");
    const single = !/\s/.test(nm);
    if (PERSON_KEYS.has(key) && CYR.test(nm) && !KEEP.has(nm) && !(key === "label" && single)) {
      fake(nm);
      const parts = nm.split(/\s+/);
      if (parts.length > 1) parts.forEach((p) => p.length > 3 && fake(p));
    }
    if (LOGIN_KEYS.has(key) && isLogin(v)) fakeLogin(v);
  }
  // 2) заменить везде (в том числе внутри текстов)
  function replaceText(s) {
    let out = s.replace(/\+?3?8?0\d{2}[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}/g, "+380 00 000 00 00");
    // один проход по всем именам сразу: подставленное выдуманное имя уже не заменяется повторно
    if (!re || reSize !== names.size) {
      const keys = [...names.keys()].sort((a, b) => b.length - a.length).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      re = keys.length ? new RegExp(`(?<![А-Яа-яЁёІіЇїЄєҐґ])(${keys.join("|")})(?![а-яёіїєґ])`, "g") : null;
      reSize = names.size;
    }
    return re ? out.replace(re, (m) => names.get(m) ?? m) : out;
  }
  function apply(x, key) {
    if (Array.isArray(x)) return x.map((v) => apply(v, key));
    if (x && typeof x === "object") {
      const o = {};
      for (const [k, v] of Object.entries(x)) o[replaceText(k)] = apply(v, k);
      return o;
    }
    if (typeof x !== "string") return x;
    if (LOGIN_KEYS.has(key) && logins.has(x.trim())) return logins.get(x.trim());
    return replaceText(x);
  }
  return {
    run(json) {
      collect(json);
      return apply(json);
    },
    names,
    logins,
  };
}
