# Accounts with Supabase Auth (Phase 3C)

Driftwise has two account systems in its code. Only one is used at a time, and
`hosting.account_mode()` chooses:

| Mode | When | What happens |
|---|---|---|
| `legacy` | `SUPABASE_PUBLISHABLE_KEY` isn't set | The original accounts in `people.py`. **This is what the live site uses today** |
| `supabase` | It's set, and the other Supabase settings are right and allowed here | Sign-in through Supabase Auth, in `auth.py` |
| `off` | It's set, but something is missing, mixed up or not allowed | Accounts say "not available". They are never quietly kept in a file instead |

**Don't set `SUPABASE_PUBLISHABLE_KEY` online yet.** Everything is built, but nothing
has met the real service. That is Phase 3C-5, on `driftwise-preview` only.

## What is done, and what isn't

| Part | Built | Tested with a fake Supabase | Still needs the real service |
|---|---|---|---|
| Email sign-in and its errors | Yes | Yes | Yes |
| Email sign-up ("check your email") | Yes | Yes | Yes, and it needs a domain and Resend |
| Email confirmation page (`/auth/confirm`) | Yes | Yes | Yes, and it needs the email template below |
| "Forgot password" (`/auth/reset`) | Yes | Yes | Yes, and it needs email and the template below |
| Google sign-in with PKCE and state | Yes | Yes | **Yes, with a real Google account** |
| HttpOnly cookies | Yes | Yes | Yes, on a Vercel preview |
| Renewing tokens, also for many requests at once | Yes | Yes | Yes, with two copies of the site |
| Signing out | Yes | Yes | Yes |
| Deleting an account | Yes | Yes | Yes: deleting with an `sb_secret_` key is unproven |
| Protection from other websites (CSRF) | Yes | Yes | No, it doesn't involve Supabase |
| Names from `profiles` | Yes | Yes | Yes, including a real sign-up creating the profile |
| Trips with version checks, keeping both copies | Yes | Yes | **Yes: truly parallel saves in real Postgres** |
| Retrying saves, lost answers, deleted trips | Yes | Yes (`frontend/tests`, 800 random runs) | Yes, with two real devices |
| Editing the name and home currency | Yes | Yes | Yes |
| Hearts (favourites) on every device | Yes | Yes (500 random runs) | Yes, with two real devices |
| The pages: buttons, messages, phones | Yes | Yes, in a real browser | A look on a real phone |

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

- **Confirming an email.** The link opens a page that explains itself and has a
  "Confirm my email" button. Opening it changes nothing, so an email scanner can't
  use the link up. Pressing the button confirms the address but doesn't sign anyone
  in (the session Supabase offers is ended at once), so a link sent by an attacker
  can't sign someone in to the attacker's account. A link works once.

- **Forgot password.** The answer is the same, and takes about the same time, whether
  or not the account exists. The emailed link opens our own page; opening it changes
  nothing, and it works once. If the new password is refused, the person can try
  another without a new link: a 10-minute HttpOnly cookie remembers that the link was
  good. A new password signs the person out on every device. A Google-only account can
  get a password this way too. (An email that takes Supabase longer than 1.5 seconds
  to send could still be noticed with a stopwatch.)

## How hearts stay in step

Each tap is noted in the browser as "add" or "remove" until the account has it, so it
works offline and an old list never overwrites the account. Sending one twice is
harmless. Hearts given before signing in join the account. Signing out removes them from
that browser. The limit is 500.

## How trips stay safe

- Flask asks the database with the person's **own** token, so Row Level Security
  applies. Each request also names the owner. The secret key has no rights here.
- The page sends `X-Trip-Version` with every save and deletion: `new`, or the
  version it started from and the id of the save that made it, like `3/abc123`. The
  id matters because a trip that is deleted and made again starts at version 1 again.

| Answer | Meaning | What the page does |
|---|---|---|
| 200 + `version` | Saved (or the same save arrived twice) | Remembers the version |
| 409 `conflict` + the account's copy | It changed on another device | Keeps both, labelled "(conflicting copy)" |
| 410 `deleted` | It was deleted on another device | Keeps unsaved work as "(restored copy)" |
| 413 `too_big`, 422 `bad_trip`, 422 `trip_limit` | It can't be saved as it is | Keeps it here, saves the others, and waits for a change |
| 428 `version_needed` | An out-of-date page | Reload |
| 429, 5xx, no answer | Not now | Tries again after 15 seconds, then longer each time, up to 5 minutes |

- **Lost answers.** Each save has an id, noted in the browser before it's sent. If the
  account's copy carries one of those ids, the save had worked: no second copy.
- **Automatic additions** (the planner adds missing meals when a trip opens) don't count as
  a change. They're saved with the person's next edit.
- **Two people, one browser.** If a sign-in runs out and someone else signs in, the
  first person's unsaved trips are put aside on that device until they return.
- **Known limits.** Trips kept in a browser from before this version have no version
  number, so the first time they meet a changed copy both are kept. All of a person's
  trips are sent in one answer; Vercel allows about 4.5 MB, so an account with very
  many large trips could reach that. Loading them one by one would fix it.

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
4. When email is set up, the "Confirm signup" template must link to our page:
   `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email`
   and the "Reset password" template to:
   `{{ .SiteURL }}/auth/reset?token_hash={{ .TokenHash }}&type=recovery`
   The complete texts are in `supabase/emails/`. New Free projects can only change them
   after setting up their own sender. Until then, Supabase's own email service only
   writes to the project's team members, two an hour, with its own links.

## Supabase's limits and our shared address (decide before launch)

Supabase Auth counts some requests per internet address. Every visitor reaches it
through our server, so they all share one allowance. From its documentation and
source code (December 2026):

| Request | Allowance per address | When we send it |
|---|---|---|
| Sign in, renew a token, finish Google | 150 per 5 minutes, at most about 30 at the same moment | Each sign-in, and about once an hour per active person |
| Sign up | 30 per 5 minutes | Each new account |
| Confirm an email | 30 per 5 minutes | Each confirmation |
| "Whose token is this?", sign out | Not limited by address | Each account request |

150 per 5 minutes is 1,800 an hour: roughly **900 people active in the same hour**
if each signs in and renews once. A sudden rush of more than 30 in a moment would hit
it earlier. For testing and a small launch it's enough. If it is reached, people who
are signed in keep working while their token is still good, and others see "too many
tries, please wait": nobody is signed out.

| Option | Good | Not so good |
|---|---|---|
| A. Leave it | Nothing to do; strongest protection | Could refuse real people on a busy day |
| B. Raise the limits in Supabase's dashboard | One setting; no code; sign-in design unchanged | Supabase's own guard against password guessing gets weaker. Ours stays: 10 tries per visitor per 15 minutes (`limits.py`) |
| C. Longer-lasting access tokens (for example 2 hours) | Fewer renewals; signing out still works at once, as we check each request | Doesn't help with many sign-ins; a stolen token lasts longer if used directly on the database |
| D. "IP address forwarding" | Supabase counts each visitor separately: the proper fix | Needs the **secret** key on sign-in requests, which the approved design doesn't allow. A wrongly trusted address would let someone dodge the limits. Needs its own security review |
| E. Let the browser talk to Supabase directly | Each visitor has their own address | Page scripts would hold the tokens. Not acceptable |

**Decided (20 December 2026): A for now.** Nothing has been changed. **Before a public
launch: do B** (see step 5 below), and review **D** only if the site grows past that. The
secret key isn't used for signing in.

## Moving the live site safely

The original accounts (`people.py`) keep working until this is finished. Without
Supabase settings, Render keeps them in a file that is wiped at every restart, so
**they must not be the final account system.**

1. Test everything (Phase 3C-5) on `driftwise-preview` with two real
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
5. Raise Supabase's sign-in limits (option B above). Add the production settings, with
   a new `SECRET_KEY`, while the site isn't public yet. Test sign-in, trips, sign-out and deletion.
6. Change the code so production **requires** Supabase accounts: with the
   publishable key missing, accounts are off instead of `legacy`. This is the step
   that retires the temporary file, so it comes only after step 5 works.
7. Update the privacy page: passwords and sign-in are handled by Supabase, and
   optionally Google; favourites are kept in the account; two more short-lived cookies
   are used while signing in with Google or choosing a new password.
8. Switch over. To go back, remove `SUPABASE_PUBLISHABLE_KEY` before step 6, or
   redeploy the previous version after it. Trips saved in the new tables stay there.
