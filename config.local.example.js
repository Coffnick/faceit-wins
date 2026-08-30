/**
 * Скопируй в `config.local.js` (он в .gitignore), если не хочешь вводить
 * секреты на пульте. Пульт всё равно умеет сохранить их в data/store.json.
 *
 * Для входа стримера через FACEIT нужны все три значения. Стример после этого
 * только жмёт «Войти через FACEIT» — ключ подставляется сам.
 */
module.exports = {
  FACEIT_API_KEY: 'вставь-server-side-ключ',
  NGROK_AUTHTOKEN: 'вставь-ngrok-authtoken',
  GAME: 'cs2',
  GOAL_WINS: 10,
  CHALLENGE_START: null,
};
