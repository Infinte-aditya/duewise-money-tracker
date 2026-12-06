# Duewise

A responsive expense and borrowed-money tracker built with plain HTML, CSS and JavaScript. No install or build step is required.

## Use the hosted app

**[Open Duewise](https://infinte-aditya.github.io/duewise-money-tracker/)**

The hosted app starts with an empty workspace. Each visitor creates their own admin PIN and adds their own members and records.

## Install on your phone

Duewise is an installable Progressive Web App (PWA), so no app-store download is needed.

- **Android:** open the hosted link in Chrome, then choose **Install app** or **Add to Home screen** from the browser menu.
- **iPhone:** open the hosted link in Safari, tap **Share**, then choose **Add to Home Screen**.
- Open Duewise online once before using it offline. The service worker caches only the public application shell; your financial records remain in local browser storage and are never copied into the cache.
- Home-screen installation opens the app in standalone mode with Duewise icons and phone safe-area support. Notifications still require permission and the app to be open.

## Run locally

From this directory:

```bash
python3 -m http.server 4173 --bind 127.0.0.1
```

Open **http://127.0.0.1:4173** in a browser.

## Features

- **First-run setup:** create a private 4–12 digit admin PIN. There are no preloaded people, financial records, or default passwords.
- **Viewer mode:** browse and search records without permission to change them.
- **Admin mode:** add/edit members, record borrowed money and expenses, change amounts/dates, settle loans, delete records, choose a currency, and change the PIN.
- **Borrowed-money ledger:** track the person, amount, borrowed date, payback due date, notes, and settlement status.
- **Expense analysis:** monthly totals, category breakdowns, and searchable expense history.
- **Persistence:** records and preferences are stored in the current browser's `localStorage`; admin access lasts for the current tab.

## Reminders

- The Reminders screen shows active repayments sorted by due date.
- Browser notifications require permission and are checked on launch and every 15 minutes **while the app is open**. A daily marker prevents duplicate alerts. They do not run after the app is closed.
- **Send reminder** opens WhatsApp with a pre-filled message when a phone number exists, or an email draft when only an email exists. Sharing/copying is available where supported. Nothing is sent automatically.

## Privacy and scope

This release is a single-device, local-only app. Each browser has a separate workspace; records are not synchronized between friends or devices. The PIN protects the editing interface but is not server-grade authentication. Multi-user accounts, secure server enforcement, cloud sync, and automatic SMS/email delivery would require a backend and provider credentials.

## Check

```bash
bash .agent/check.sh
```

The checks use Node's built-in test runner for date boundaries, totals, admin-denied mutations, settlement, empty-workspace initialization, storage normalization, escaping, removal of seeded values, and static HTML integrity. Browser tests cover first-run setup, CRUD flows, persistence, notification deduplication, legacy-data migration, and desktop/mobile layouts.

## Hosting

The production site is published from the root of the `gh-pages` branch of `Infinte-aditya/duewise-money-tracker` using GitHub Pages.
