# The emails Driftwise sends

Supabase sends them. Paste each file into the dashboard, under **Authentication → Email
Templates** (this needs your own sender settings there). Change them here first, then there.

| Template in Supabase | Subject | File |
|---|---|---|
| Confirm sign up | `Confirm your email for Driftwise` | `confirm.html` |
| Reset password | `Choose a new Driftwise password` | `reset.html` |

- The links go to our own pages, where the person presses a button. Opening a link, as
  some email scanners do, changes nothing.
- They never show the name someone typed when signing up: a stranger could put a
  message or a link there and have us send it.
- No pictures, no tracking. Switch off "click tracking" at the sender: it rewrites the
  links.
