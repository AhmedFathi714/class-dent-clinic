const USERNAME_PATTERN = /^[a-z0-9._-]{3,80}$/;

/**
 * Usernames are global login identifiers: lowercase ASCII handles containing
 * only letters, digits, dot, underscore and hyphen.
 *
 * @param {unknown} value
 * @returns {string}
 */
function normalizeUsername(value) {
  if (typeof value !== 'string') throw new Error('Invalid username');
  const username = value.trim().toLowerCase();
  if (!USERNAME_PATTERN.test(username)) throw new Error('Invalid username');
  return username;
}

module.exports = { normalizeUsername, USERNAME_PATTERN };
