# Security policy

Justcontinue reads your coding-agent sessions, so its own security matters.

## Reporting a vulnerability

Please report security issues privately through GitHub's "Report a vulnerability" button on this repository (Security tab). Do not open a public issue. You'll get a reply within 7 days.

## Design rules

- No network requests and no runtime dependencies.
- Notes stay in `~/.justcontinue`, readable only by your user account.
- Common secret formats are hidden before anything is saved.
- Notes are given to the next client as background, not instructions. Permissions never carry over.
- Client settings change only through `init` and `uninstall`, after you agree.
