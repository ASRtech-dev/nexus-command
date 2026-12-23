# Security

## Report a vulnerability

Please do not open a public issue. Use **Security → Report a vulnerability** on GitHub. Include the steps to reproduce it, and use fictional data only.

This project is maintained in spare time, so there is no guaranteed response time. Fixes are made on the latest version.

## Before you use real data

- Create your own administrator in the setup wizard. The demo account has a public password.
- Keep the ports on `127.0.0.1`. To share Nexus on a network, put it behind HTTPS and access control that you manage.
- Keep a private copy of `.env`. Without its keys, encrypted data in a backup cannot be read.
- Review the personal-data filter with your own examples. It can miss names, companies and addresses in free text.
- Files in `shared_intake/` and in the database volume are not encrypted by Nexus. Use disk encryption.
