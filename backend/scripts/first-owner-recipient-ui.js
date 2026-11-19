'use strict';
(() => {
  const element = id => document.getElementById(id);
  let generation = 0, challenge = null, clearTimer = null;
  const status = text => { element('status').textContent = text; };
  function clear() {
    generation += 1;
    clearTimeout(clearTimer);
    challenge = null;
    for (const id of ['private-key', 'envelope', 'challenge', 'password', 'fingerprint']) element(id).value = '';
    element('password').type = 'password';
    element('reveal').textContent = 'Reveal password';
    element('reveal').setAttribute('aria-pressed', 'false');
    element('credential').hidden = true;
    element('identity').textContent = '';
    element('expiry').textContent = '';
    element('challenge-details').textContent = '';
    element('confirm').checked = false;
    element('confirm').disabled = true;
    element('sign').disabled = true;
    status('Sensitive data cleared.');
  }
  async function fileText(id) {
    const file = element(id).files[0];
    if (!file || file.size > 65536) throw new Error('Select a supported local file');
    return file.text();
  }
  function startExpiry() { clearTimeout(clearTimer); clearTimer = setTimeout(clear, 120000); }
  async function guarded(action) {
    const current = generation;
    try { await action(() => generation === current && !document.hidden); }
    catch { if (generation === current) { clear(); status('Could not complete safely. Check the files, verified fingerprint and expiry, then select them again.'); } }
  }
  element('open').addEventListener('click', () => guarded(async isCurrent => {
    const credential = await FirstOwnerRecipient.openEnvelope(JSON.parse(await fileText('envelope')), await fileText('private-key'), element('fingerprint').value.trim());
    if (!isCurrent()) return;
    element('password').type = 'password';
    element('reveal').textContent = 'Reveal password';
    element('reveal').setAttribute('aria-pressed', 'false');
    element('password').value = credential.temporaryPassword;
    element('identity').textContent = `Login: ${credential.username || credential.email}${credential.userId ? ` · Account: ${credential.userId}` : ''}`;
    element('expiry').textContent = `Expires: ${new Date(credential.expiresAt).toLocaleString()}`;
    element('credential').hidden = false;
    status('Credential authenticated locally. Password is masked.');
    startExpiry();
  }));
  element('reveal').addEventListener('click', () => {
    const revealed = element('password').type === 'password';
    element('password').type = revealed ? 'text' : 'password';
    element('reveal').textContent = revealed ? 'Hide password' : 'Reveal password';
    element('reveal').setAttribute('aria-pressed', String(revealed));
  });
  element('review').addEventListener('click', () => guarded(async isCurrent => {
    const selected = JSON.parse(await fileText('challenge'));
    FirstOwnerRecipient.challengeMessage(selected);
    if (Date.parse(selected.expiresAt) <= Date.now() || selected.recipientFingerprint !== element('fingerprint').value.trim()) throw new Error('Invalid challenge');
    if (!isCurrent()) return;
    challenge = selected;
    element('challenge-details').textContent = `Account: ${selected.userId}\nClinic: ${selected.clinicId}\nOriginal bootstrap: ${selected.bootstrapEventId}\nExpires: ${selected.expiresAt}\nRecipient fingerprint: ${selected.recipientFingerprint}`;
    element('confirm').checked = false;
    element('confirm').disabled = false;
    element('sign').disabled = true;
    status('Verify this account through your trusted channel before signing.');
    startExpiry();
  }));
  element('confirm').addEventListener('change', () => { element('sign').disabled = !element('confirm').checked || !challenge; });
  element('challenge').addEventListener('change', () => { challenge = null; element('confirm').checked = false; element('confirm').disabled = true; element('sign').disabled = true; element('challenge-details').textContent = ''; });
  element('sign').addEventListener('click', () => guarded(async isCurrent => {
    if (!challenge || !element('confirm').checked) throw new Error('Confirm account first');
    const request = await FirstOwnerRecipient.signRecovery(challenge, await fileText('private-key'), element('fingerprint').value.trim());
    if (!isCurrent()) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(request)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'first-owner-recovery-request.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    clear(); status('Signed request downloaded. Send only this request to the authorized operator.');
  }));
  element('clear').addEventListener('click', clear);
  document.addEventListener('visibilitychange', () => { if (document.hidden) clear(); });
  window.addEventListener('pagehide', clear);
  if (location.protocol !== 'file:') {
    clear();
    for (const input of document.querySelectorAll('button,input')) input.disabled = true;
    status('Open the verified utility as a local file, not from a website.');
  }
})();
