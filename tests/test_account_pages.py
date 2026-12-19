# tests/test_account_pages.py
# Checks editing the profile, favourites and "forgot password" with Supabase
# accounts, against the FAKE Supabase in test_auth.py. No real email is sent.
#
# Run from the project folder:   python -m unittest discover -s tests -v

import os
import pathlib
import sys
import time
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import test_auth as ta  # noqa: E402
import test_backend as tb  # noqa: E402


class SignedIn(ta.AuthBase):
    def setUp(self):
        super().setUp()
        self.asha = self.fake.add_user("asha@example.test")
        self.login()


class EditProfile(SignedIn):
    def edit(self, client=None, **body):
        return (client or self.client).put("/api/me", json=body, headers=tb.ORIGIN)

    def test_change_name_and_currency(self):
        r = self.edit(name="  Asha   Rao ", currency="INR")
        self.assertEqual((r.status_code, r.get_json()["person"]["name"], r.get_json()["person"]["currency"]), (200, "Asha Rao", "INR"))
        self.assertEqual((self.me()["name"], self.me()["currency"]), ("Asha Rao", "INR"))
        self.assertEqual(self.edit(currency="EUR").get_json()["person"]["name"], "Asha Rao")

    def test_bad_changes(self):
        for body in ({}, {"name": ""}, {"name": "x" * 61}, {"currency": "eur"}, {"currency": "EURO"}, {"currency": None}, {"avatar_url": "https://x"}):
            self.assertEqual(self.edit(**body).status_code, 400, body)
        self.assertEqual(self.me()["name"], "Asha")

    def test_only_your_own(self):
        bela = self.fake.add_user("bela@example.test", name="Bela")
        self.edit(name="Changed", id=bela["id"], user_id=bela["id"])
        self.assertEqual(self.fake.profiles[bela["id"]]["display_name"], "Bela")
        self.assertEqual(self.edit(self.new_browser(), name="X").status_code, 401)

    def test_outage(self):
        self.fake.force["rest/profiles"] = (500, {})
        self.assertEqual(self.edit(name="X").status_code, 503)

    def test_the_page_is_told_what_works_here(self):
        self.assertEqual(set(self.client.get("/api/me").get_json()["features"].values()), {True})
        old = self.backend(tb.LOCAL)
        self.assertEqual(set(old.get("/api/me").get_json()["features"].values()), {False})


class Favorites(SignedIn):
    def heart(self, place, client=None, method="put"):
        return getattr(client or self.client, method)(f"/api/my/favorites/{place}", json={}, headers=tb.ORIGIN)

    def hearts(self, client=None):
        return (client or self.client).get("/api/my/favorites").get_json()["favorites"]

    def test_add_list_remove_on_two_devices(self):
        for place in ("kyoto", "porto", "kyoto"):
            self.assertEqual(self.heart(place).status_code, 200)
        self.assertEqual(self.hearts(), ["kyoto", "porto"], "no duplicates")
        phone = self.new_browser()
        self.login(client=phone)
        self.assertEqual(self.hearts(phone), ["kyoto", "porto"])
        for _ in range(2):
            self.assertEqual(self.heart("kyoto", phone, "delete").status_code, 200)
        self.assertEqual(self.hearts(), ["porto"])

    def test_two_people(self):
        self.fake.add_user("bela@example.test")
        other = self.new_browser()
        self.login("bela@example.test", other)
        self.heart("kyoto")
        self.assertEqual(self.hearts(other), [])
        self.heart("kyoto", other, "delete")
        self.assertEqual(self.hearts(), ["kyoto"])
        self.heart("kyoto", other)
        self.heart("kyoto", method="delete")
        self.assertEqual((self.hearts(), self.hearts(other)), ([], ["kyoto"]))
        self.assertEqual({c[3] for c in self.fake.rest_calls}, {ta.PUBLISHABLE}, "never with the secret key")

    def test_limit_bad_ids_and_signed_out(self):
        self.fake.favorites = [(self.asha["id"], f"p{i}") for i in range(500)]
        r = self.heart("one-more")
        self.assertEqual((r.status_code, r.get_json()["code"]), (422, "favorite_limit"))
        self.assertEqual(self.heart("p3").status_code, 200, "one it already has isn't a problem")
        for bad in ("UPPER", "a b", "x" * 65, "a,b", "eq.x"):
            self.assertEqual(self.heart(bad).status_code, 422, bad)
            self.assertEqual(self.heart(bad, method="delete").status_code, 422, bad)
        stranger = self.new_browser()
        self.assertEqual([stranger.get("/api/my/favorites").status_code, self.heart("kyoto", stranger).status_code], [401, 401])

    def test_lost_answer_and_outage(self):
        self.fake.lose = [("POST", "/favorites")]
        self.assertEqual(self.heart("kyoto").status_code, 503)
        self.assertEqual(self.heart("kyoto").status_code, 200)
        self.assertEqual(self.hearts(), ["kyoto"])
        self.fake.force["rest/favorites"] = (500, {})
        self.assertEqual(self.client.get("/api/my/favorites").status_code, 503)

    def test_deleted_with_the_account(self):
        self.heart("kyoto")
        self.post("/api/me/delete", {"password": ta.PASSWORD})
        self.assertEqual(self.fake.favorites, [])


class ForgotPassword(ta.AuthBase):
    NEW = "a-brand-new-one"

    def setUp(self):
        super().setUp()
        self.user = self.fake.add_user("asha@example.test")

    def ask(self, email="asha@example.test"):
        return self.post("/api/password/forgot", {"email": email})

    def link(self):
        self.ask()
        return self.fake.emails[-1][1]

    def choose(self, token, password=NEW, again=None, headers=tb.ORIGIN):
        self.fake.rate.clear()
        return self.client.post("/auth/reset", data={"token_hash": token, "password": password, "again": password if again is None else again}, headers=headers)

    def test_the_answer_never_says_who_has_an_account(self):
        answers = [self.ask(), self.ask("nobody@example.test")]
        for forced in ((429, {}), (500, {}), (422, {"error_code": "email_address_invalid"})):     # (only real accounts can cause these)
            self.fake.rate.clear()
            self.fake.force["recover"] = forced
            answers.append(self.ask())
        self.assertEqual({(r.status_code, r.get_data()) for r in answers}, {(200, answers[0].get_data())})
        self.assertEqual(len(self.fake.emails), 1)

    def test_a_stopwatch_cannot_tell_either(self):
        self.auth.STEADY_SECONDS, self.fake.email_delay = 0.6, 0.3
        took = []
        for email in ("asha@example.test", "nobody@example.test"):
            t = time.monotonic()
            self.ask(email)
            took.append(time.monotonic() - t)
        self.assertGreaterEqual(min(took), 0.6)
        self.assertLess(abs(took[0] - took[1]), 0.25)

    def test_problems_asking(self):
        self.assertEqual(self.ask("not an email").status_code, 400)
        os.environ["SUPABASE_URL"] = "http://127.0.0.1:9"
        self.assertEqual(self.ask().status_code, 503)

    def test_asking_is_limited(self):
        self.assertEqual([self.ask("n@example.test").status_code for _ in range(6)], [200] * 5 + [429])

    def test_whole_flow(self):
        self.login()
        phone = self.new_browser()
        self.login(client=phone)
        token = self.link()
        page = self.client.get(f"/auth/reset?token_hash={token}&type=recovery")
        self.assertIn('name="password"', page.get_data(as_text=True))
        self.assertIn((token, "recovery"), self.fake.links, "opening the link must not use it up")
        r = self.choose(token)
        self.assertEqual(r.status_code, 200)
        self.assertIn("Your password is changed", r.get_data(as_text=True))
        self.assertIsNone(self.me(), "this browser is signed out")
        self.assertIsNone(self.me(phone), "and so is every other device")
        self.assertEqual(self.fake.sessions, {})
        self.assertEqual(self.login().status_code, 401, "the old password must stop working")
        self.assertEqual(self.login(password=self.NEW).status_code, 200)

    def test_used_old_and_made_up_links(self):
        token = self.link()
        self.choose(token)
        for bad in (token, "f" * 32, "short", "<script>alert(1)</script>"):
            r = self.choose(bad, "another-password")
            self.assertEqual(r.status_code, 400)
            self.assertIn("doesn't work any more", r.get_data(as_text=True))
        for query in ("", f"?token_hash={'f' * 32}", f"?token_hash={'f' * 32}&type=email", "?token_hash=<x>&type=recovery"):
            self.assertEqual(self.client.get("/auth/reset" + query).status_code, 400)
        self.assertEqual(self.choose("").status_code, 400, "no link and no waiting session")
        self.assertEqual(self.login(password=self.NEW).status_code, 200)

    def test_a_refused_password_can_be_tried_again_with_the_same_link(self):
        token = self.link()
        for password, again, said in ((ta.PASSWORD, "different!", "the same"), ("short", None, "at least 8")):
            r = self.choose(token, password, again)
            self.assertEqual(r.status_code, 400)
            self.assertIn(said, r.get_data(as_text=True))
            self.assertIn(token, r.get_data(as_text=True), "the link isn't used up yet")
        for password, said in ((ta.PASSWORD, "current password"), ("password123", "too easy")):
            r = self.choose(token, password)
            self.assertEqual(r.status_code, 400)
            self.assertIn(said, r.get_data(as_text=True))
            self.assertIsNone(self.me(), "never signed in by a link")
            token = ""                                    # now the short session waits in the cookie
        cookie = r.headers.get("Set-Cookie")
        for flag in ("__Host-driftwise_reset=", "HttpOnly", "Secure", "SameSite=Lax", "Max-Age=600"):
            self.assertIn(flag, cookie)
        self.assertEqual(self.choose("").status_code, 200)
        self.assertIsNone(self.client.get_cookie("__Host-driftwise_reset"))
        self.assertEqual(self.login(password=self.NEW).status_code, 200)

    def test_an_outage_half_way(self):
        token = self.link()
        self.fake.force["user"] = (500, {})
        self.assertEqual(self.choose(token).status_code, 503)
        self.fake.force.clear()
        self.assertEqual(self.choose("").status_code, 200)

    def test_other_websites_cannot_send_it(self):
        token = self.link()
        for headers in ({}, {"Origin": "https://evil.example"}, {"Origin": "null"}):
            self.assertEqual(self.choose(token, headers=headers).status_code, 403)
        self.assertIn((token, "recovery"), self.fake.links)

    def test_guessing_links_is_limited(self):
        codes = [self.client.post("/auth/reset", data={"token_hash": "f" * 32, "password": self.NEW, "again": self.NEW}, headers=tb.ORIGIN).status_code
                 for _ in range(11)]
        self.assertEqual(codes, [400] * 10 + [429])

    def test_google_accounts_can_get_a_password_too(self):
        self.google_login("gita@example.test")
        self.assertEqual((self.me()["password"], self.me()["google"]), (False, True))
        self.ask("gita@example.test")
        self.choose(self.fake.emails[-1][1])
        self.login("gita@example.test", password=self.NEW)
        self.assertEqual((self.me()["password"], self.me()["google"]), (True, True))

    def test_nothing_secret_in_the_log(self):
        token = self.link()
        self.fake.force["user"] = (418, {"error_code": "odd"})
        self.choose(token)
        self.fake.force["recover"] = (500, {})
        self.ask()
        for s in (token, self.NEW, "asha@example.test"):
            self.assertNotIn(s, self.log.getvalue())
        self.assertIn("auth.py:", self.log.getvalue())


if __name__ == "__main__":
    unittest.main(verbosity=2)
