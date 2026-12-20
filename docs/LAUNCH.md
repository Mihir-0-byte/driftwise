# Launch checklist

What is left before Driftwise goes public with Supabase accounts. Nothing here has been
done unless it's ticked. Never put a key or a password in this file. Background and
reasons: [ACCOUNTS.md](ACCOUNTS.md).

## 1. Try it on the Vercel Preview (test project only)

- [ ] Vercel, scope **Preview**, branch `vercel-migration` only: `SUPABASE_URL`,
      `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` (all of `driftwise-preview`), a new
      random `SECRET_KEY`, and `PREVIEW_DATABASE` = `on`. Then build the Preview again.
- [ ] Supabase, Redirect URLs: the Preview's `/auth/callback` with `?state=*` at the end.
- [ ] Google sign-in, password sign-in, a trip on two devices, favourites, sign-out and F5,
      on a computer and a phone. Emails were tested on `localhost`; their links use the Site
      URL, so they can't be tried on the Preview without changing it.

## 2. Accounts and services to arrange

- [ ] **A domain.** Needed for emails to the public and for the address people visit.
- [ ] **Resend:** verify a subdomain such as `mail.`, click and open tracking off, and a
      sending-only key limited to that domain.
- [ ] **Supabase production project.** The Free plan allows 2 active projects, pauses a
      project after a week without use, and has no automatic backups. Decide: a paid plan,
      or pause a project and accept those limits.
- [ ] **Vercel plan.** Check that its terms allow what Driftwise will be used for.
- [ ] **Google app:** status "In production". With only name, email and profile and no logo,
      Google doesn't require verification.

## 3. Production project

- [ ] Migrations 0000 to 0006 and the RLS test, then the read-only baseline.
- [ ] Email confirmation on, anonymous sign-ins and manual linking off.
- [ ] The domain as Site URL, and its exact `/auth/callback?state=*`.
- [ ] Resend as sender, and both texts from `supabase/emails/`.
- [ ] Google sign-in, with the production callback added in Google Cloud.
- [ ] Sign-in limits raised (option B in ACCOUNTS.md).

## 4. Code and switch-over

- [ ] Does the live site have accounts worth keeping? (ACCOUNTS.md, "Moving the live site")
- [ ] Production requires Supabase accounts: no quiet return to the temporary file.
- [ ] Production settings on Vercel with a new `SECRET_KEY`, tested before it's public.
- [ ] Privacy page checked against the final services.
- [ ] Go live, then a short check of sign-up, reset, Google, trips and deletion.
- [ ] Keep Render for a few days as the way back, then switch it off.

## 5. Clean-up

- [ ] Delete the email test account in `driftwise-preview`.
