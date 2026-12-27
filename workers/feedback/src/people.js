/** Имена и цвета сотрудников по логину — из карточек «Расписания» (журналы разделов хранят логины). */
export async function peopleByLogin(env) {
  const cards = await env.DB.prepare(
    "SELECT login, name, color, sort FROM sched_managers WHERE deleted_at IS NULL AND login IS NOT NULL ORDER BY sort, id",
  ).all();
  const people = {};
  for (const c of cards.results || []) people[String(c.login).toLowerCase()] = { name: c.name, color: c.color || null, sort: Number(c.sort) || 100 };
  return people;
}
