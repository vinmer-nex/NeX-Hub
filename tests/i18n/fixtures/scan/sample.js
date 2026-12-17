// Комментарий с кириллицей не должен находиться
/* Блочный комментарий с кириллицей */
const ok = 'Hello';
const bad = 'Привет';
const tpl = `Значение: ${'вложенная строка'}`;
const escaped = '\u041f\u0440\u0438\u0432\u0435\u0442';
const re = /[а-яА-Я]+/;
const url = `https://example.com/${ok}`;
const multi = "строка " +
  "вторая";
