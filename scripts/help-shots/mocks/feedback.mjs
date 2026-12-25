// Заявки «Предложить улучшение»: пустой список, чтобы кнопка не показывала ошибку.
export default {
  "GET /requests/mine": () => ({ ok: true, items: [], unread: 0 }),
};
