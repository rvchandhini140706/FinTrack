# FinTrack

A simple personal finance tracker. Create an account, record income and expenses, set a monthly budget, and see where your money goes. Each user only sees their own data.

## Features

- Account creation and login (passwords hashed with scrypt, 7-day sessions in an HttpOnly cookie)
- Record income and expenses with category and date
- Monthly summary, budget progress bar and spending-by-category report
- Income vs expenses chart for the last 6 months
- An expense is rejected if it would make that month's balance negative
- Deleting a transaction asks for confirmation first
- Data stored in SQLite, no frameworks and no npm dependencies

## Requirements

Node.js 22.5 or newer (uses the built-in `node:sqlite`).

## Run it

```bash
node server.js
```

Open http://localhost:3000 and create an account.

Optional environment variables:

| Variable   | Default         | Purpose                                      |
|------------|-----------------|----------------------------------------------|
| `PORT`     | `3000`          | Port to listen on                            |
| `DB_FILE`  | `./fintrack.db` | Where the SQLite database is stored          |
| `NODE_ENV` | (unset)         | Set to `production` to mark cookies `Secure` |

## Project structure

```
fintrack/
├── server.js        Server, API and SQLite database
├── package.json
├── public/
│   ├── index.html   Login screen and app
│   ├── style.css
│   └── app.js
└── .gitignore       Keeps the database and .env out of Git
```

## API

| Method | Path                    | Auth | Purpose                    |
|--------|-------------------------|------|----------------------------|
| POST   | `/api/register`         | No   | Create account and log in  |
| POST   | `/api/login`            | No   | Log in                     |
| POST   | `/api/logout`           | No   | Log out                    |
| GET    | `/api/data`             | Yes  | User, transactions, budget |
| POST   | `/api/transactions`     | Yes  | Add a transaction          |
| DELETE | `/api/transactions/:id` | Yes  | Delete a transaction       |
| PUT    | `/api/budget`           | Yes  | Set the monthly budget     |

## Notes before deploying

- Serve it over HTTPS and set `NODE_ENV=production`.
- There is no password reset or email verification yet.
- The login limiter is in memory and resets when the server restarts.
- If you ran an earlier version without accounts, its old transactions are not attached to any user and will not appear.

## Push to GitHub

```bash
git init
git add .
git commit -m "FinTrack with login and SQLite"
git branch -M main
git remote add origin https://github.com/<your-username>/fintrack.git
git push -u origin main
```
