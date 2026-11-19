# Offline common/compromised password blocklist

Source: [SecLists NCSC 100k most-used-passwords corpus](https://raw.githubusercontent.com/danielmiessler/SecLists/1a7bb9127eca9e6ff2fc0301c597fe6e16a0cb56/Passwords/Common-Credentials/100k-most-used-passwords-NCSC.txt).
Pinned upstream commit: `1a7bb9127eca9e6ff2fc0301c597fe6e16a0cb56`.
Retrieved/reviewed: 2026-11-18. License: MIT; see LICENSE.
Source SHA-256: `c2e5696882c603b76bb67a47ee970897e5a76fc4c3f5547abe3d0ca340c576e0`.
Source entries: 99,840. Retained unique fingerprints: 97,747.

This is a bounded common/compromised-password corpus, not an exhaustive breach
check. No candidate password or password prefix is sent to any external service.
The upstream NCSC corpus is mirrored by the maintained SecLists project. Its
original NCSC publication is archived; the pinned mirror is the reproducible source.

All canonical source entries are retained, regardless of length. A short compromised
password can meet the 15-character requirement when padded with spaces, so removing
short entries would allow a blocklist bypass. Whole-password matching ignores case
and surrounding whitespace to prevent trivial padding. The actual password length
and stored scrypt credential preserve those spaces. SHA-256 here
is only a set-membership fingerprint of public corpus data, never a credential
storage algorithm. Actual credentials use salted scrypt in the hasher adapter.

Refresh during each security/release review, and when a relevant new compromise
is reported. Download the upstream file locally, review its provenance/license,
record its pinned commit and source checksum, then regenerate this module using:
UTF-8 splitlines → NFC → lowercase → trim → deduplicate (no length filter)
→ SHA-256 UTF-8 hex → sort → export Set. Run password-policy tests and review the
diff before accepting any update. Runtime startup never downloads data.

The domain policy additionally blocks whole-password derivatives of the service,
common credential labels and supplied account context, and repeated single-codepoint
passwords. It never searches for blocked substrings inside otherwise valid phrases.
