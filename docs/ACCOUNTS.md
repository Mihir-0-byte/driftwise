# Accounts with Supabase Auth (Phase 3C)

Driftwise has two account systems in its code. Only one is used at a time, and
`hosting.account_mode()` chooses:

| Mode | When | What happens |
|---|---|---|
| `legacy` | `SUPABASE_PUBLISHABLE_KEY` isn't set | The original accounts in `people.py`. **This is what the live site uses today** |
| `supabase` | It's set, and the other Supabase settings are right and allowed here | Sign-in through Supabase Auth, in `auth.py` |
| `off` | It's set, but something is missing, mixed up or not allowed | Accounts say "not available". They are never quietly kept in a file instead |

**Don't set `SUPABASE_PUBLISHABLE_KEY` online yet.** Saving trips is not connected
to the new tables until Phase 3C-3, and the page has no Google button or "check
your email" message until Phase 3C-4.

## What is done, and what isn't

| Part | Built | Tested with a fake Supabase | Still needs the real service |
|---|---|---|---|
| Email sign-in and its errors | Yes | Yes | Yes |
| Email sign-up ("check your email") | Yes | Yes | Yes, and it needs a domain and Resend |
| Email confirmation page (`/auth/confirm`) | **No**: needs a decision, see below | No | Yes |
| "Forgot password" | **No**: needs email | No | Yes |
| Google sign-in with PKCE and state | Yes | Yes | **Yes, with a real Google account** |
| HttpOnly cookies | Yes | Yes | Yes, on a Vercel preview |
| Renewing tokens, also for many requests at once | Yes | Yes | Yes, with two copies of the site |
| Signing out | Yes | Yes | Yes |
| Deleting an account | Yes | Yes | Yes: deleting with an `sb_secret_` key is unproven |
| Protection from other websites (CSRF) | Yes | Yes | No, it doesn't involve Supabase |
| Trips and profiles in the new tables | **No**: Phase 3C-3 | No | Yes |
| Google button, messages, hearts | **No**: Phase 3C-4 | No | Yes |

The fake Supabase in `tests/test_auth.py` follows Supabase Auth's public source
code, but it is still a stand-in. **Passing tests don't prove that Google sign-in
works.**

## How it works

- **Tokens stay on the server side.** Flask signs in at Supabase and keeps the
  tokens in a cookie called `__Host-driftwise_auth`. It is signed with
  `SECRET_KEY`, and it is HttpOnly, Secure, SameSite=Lax, for this exact host
  only, and lasts 30 days from the last renewal. Page scripts can't read it.
- **Who you are comes from Supabase.** On each account request, Flask asks
  Supabase whose token it is. An id sent by the page is ignored.
- **Renewing.** Access tokens last an hour. Requests arriving together share one
  renewal. Between copies of the site, Supabase's own 10-second allowance applies.
- **Outages don't sign people out.** Only a clear "this session is over" does.
- **Signing out** ends that session at Supabase too, so a copied cookie stops
  working. Other devices stay signed in.
- **Google.** `/auth/google` makes a one-time state and PKCE verifier, kept for 10
  minutes in a second HttpOnly cookie. `/auth/callback` checks the state, swaps
  the code for tokens, and only ever goes on to one of our own pages. Problems go
  to `/login?problem=` with `cancelled`, `expired`, `failed`, `confirm_email`,
  `busy` or `unavailable`.
- **CSRF.** Every route that changes an account needs an `Origin` header from this
  site, or `Sec-Fetch-Site: same-origin`. A request with neither is refused. This
  applies to the original accounts too.
- **Deleting an account** asks for the password, or, for Google accounts, a Google
  sign-in within the last 10 minutes.

## Settings needed on the test project, before trying it for real

These are done by hand in the dashboards. Never put a key in this file or in chat.

1. Flask's settings (a local `.env`, or Vercel's Preview environment):
   `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_PUBLISHABLE_KEY` and
   `SECRET_KEY`, plus `PREVIEW_DATABASE=on` on Vercel previews.
2. Supabase → Authentication → URL Configuration → Redirect URLs. The address
   Flask sends ends in `?state=...`, and Supabase compares the whole address. So
   an exact address needs `?state=*` at the end, for example
   `https://YOUR-SITE/auth/callback?state=*`. An entry ending in `/**` already
   covers it, and addresses on the Site URL's own host are always accepted.
3. Email confirmation stays **on**.

## Decisions still open

1. **The confirmation link.** The plan was that opening the link in the email signs
   the person in. Two problems turned up: email scanners open links by themselves
   and would use up the one-time link, and an attacker could send someone a link
   that signs them in to the *attacker's* account. Recommended instead: the link
   opens a page with a "Confirm my email" button, and then the person signs in as
   usual. Not built until it's agreed.
2. **Supabase's limits count our server as one visitor.** Supabase allows about 150
   token requests per 5 minutes from one address, and every visitor reaches it
   through our server. That's fine for testing, but a busy site could hit it.
   Supabase has a setting, "IP address forwarding", that fixes it, but it requires
   the *secret* key on sign-in requests. The approved design uses the publishable
   key there, so this needs a decision before launch.

## Moving the live site safely

The original accounts (`people.py`) keep working until this is finished. Without
Supabase settings, Render keeps them in a file that is wiped at every restart, so
**they must not be the final account system.**

1. Finish 3C-3 and 3C-4, then test everything on `driftwise-preview` with two real
   accounts.
2. Find out whether the live site has accounts worth keeping (Render → Environment:
   is `SUPABASE_URL` set? If not, accounts are in the temporary file).
3. If it does, decide how to move them. The old password hashes are scrypt. Don't
   assume Supabase can import them: the safe way is to invite each person to sign
   in with Google or choose a new password, then copy their trips once their email
   is confirmed. Save a backup first. Never match accounts by an unconfirmed email.
4. Create the production project, run migrations 0000 to 0006 and the RLS test
   there, and set its Auth settings. It must not be the preview project (the code
   refuses that).
5. Add the production settings, with a new `SECRET_KEY`, while the site isn't
   public yet. Test sign-in, trips, sign-out and deletion.
6. Change the code so production **requires** Supabase accounts: with the
   publishable key missing, accounts are off instead of `legacy`. This is the step
   that retires the temporary file, so it comes only after step 5 works.
7. Update the privacy page (passwords and sign-in are handled by Supabase, and
   optionally Google).
8. Switch over. To go back, remove `SUPABASE_PUBLISHABLE_KEY` before step 6, or
   redeploy the previous version after it. Trips saved in the new tables stay there.
