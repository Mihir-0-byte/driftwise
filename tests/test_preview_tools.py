# tests/test_preview_tools.py
# Checks tools/start_preview.ps1 and tools/check_preview.py, only with the FAKE
# Supabase. Nothing here contacts a real service, and real keys are never used.
#
# Run from the project folder:   python -m unittest discover -s tests -v

import contextlib
import io
import json
import os
import pathlib
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path[:0] = [str(HERE), str(ROOT / "tools")]
import check_preview as cp  # noqa: E402
import test_auth as ta  # noqa: E402
import test_backend as tb  # noqa: E402

# Made-up keys in the real shape (they open nothing), to prove they never appear anywhere
LOOKS_REAL = {"SUPABASE_PUBLISHABLE_KEY": "sb_publishable_" + "MadeUpPublic0123456789", "SUPABASE_SECRET_KEY": "sb_secret_" + "MadeUpSecret0123456789"}


def quietly(job, *a, **k):
    """(what it returned, everything it printed)"""
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
        result = job(*a, **k)
    return result, out.getvalue()


class ToolBase(tb.Base):
    def setUp(self):
        super().setUp()
        self.fake = ta.FakeAuth()
        self.keys = {"SUPABASE_URL": self.fake.url, **cp.PRACTICE_KEYS}

    def failed(self, text):
        return [line.strip() for line in text.splitlines() if line.strip().startswith("FAIL")]


class Connect(ToolBase):
    def run_it(self):
        with cp.Guard("127.0.0.1") as guard:
            ok, text = quietly(cp.connect, self.keys)
        self.assertEqual((guard.refused, guard.reached), ([], {"127.0.0.1"}))
        return ok, text

    def test_all_well_and_only_reads(self):
        self.fake.add_user("private@example.test", name="Private Person")
        ok, text = self.run_it()
        self.assertTrue(ok, text)
        self.assertIn("19 of 19 passed", text)
        self.assertEqual({c[0] for c in self.fake.calls + self.fake.rest_calls}, {"GET"})
        for private in ("private@example.test", "Private Person", "fake-secret", "sb_publishable_test", self.fake.url):
            self.assertNotIn(private, text)

    def test_wrong_settings_are_noticed(self):
        good = {"external": {"google": True, "email": True}, "mailer_autoconfirm": False, "disable_signup": False}
        for change, name in (({"external": {"google": False, "email": True}}, "Google sign-in is on"), ({"external": {"google": True}}, "Email sign-in is on"),
                             ({"mailer_autoconfirm": True}, "Email confirmation is on"), ({"disable_signup": True}, "New accounts are allowed")):
            self.fake.force["settings"] = (200, {**good, **change})
            ok, text = self.run_it()
            self.assertEqual((ok, len(self.failed(text))), (False, 1), text)
            self.assertIn(name, self.failed(text)[0])
            self.assertIn("STOP HERE", text)

    def test_too_many_rights_are_noticed(self):
        real = self.fake.table
        self.fake.table = lambda method, table, query, body, token, key: (200, []) if table == "trips" and key == ta.SECRET else real(method, table, query, body, token, key)
        ok, text = self.run_it()
        self.assertEqual([f.split("  ")[1] for f in self.failed(text)], ["The secret key can NOT read trips"])

    def test_a_wrong_key_is_not_taken_for_a_good_refusal(self):
        ok, text = quietly(cp.connect, {**self.keys, "SUPABASE_SECRET_KEY": "wrong"})
        self.assertFalse(ok)
        self.assertGreaterEqual(len(self.failed(text)), 6)
        ok, text = quietly(cp.connect, {**self.keys, "SUPABASE_PUBLISHABLE_KEY": "wrong"})
        self.assertEqual(len(self.failed(text)), 1)

    def test_no_answer(self):
        with self.assertRaisesRegex(cp.Stop, "No answer from the project"):
            quietly(cp.connect, {**self.keys, "SUPABASE_URL": "http://127.0.0.1:9"})


def remove(client, trip_id, base):
    r = client.delete(f"/api/my/trips/{trip_id}", json={}, headers={**cp.SAME_SITE, "X-Trip-Version": base})
    return r.status_code, r.get_json()


class StressBase(ToolBase):
    """Two accounts that were there before, with things of their own."""

    def setUp(self):
        super().setUp()
        self.old = self.fake.add_user("owner@example.test", provider="google", name="Owner")
        self.earlier = self.fake.add_user("tester@example.test", provider="google", name="Earlier Test")
        self.fake.trips = [{"user_id": self.earlier["id"], "client_id": "porto", "version": 3, "name": "TEST 3C5 Porto", "data": {"id": "porto"}, "updated_at": 0}]
        self.fake.favorites = [(self.old["id"], "porto")]
        self.people = {i: json.dumps(u, sort_keys=True) for i, u in self.fake.users.items()}
        self.theirs = json.dumps([self.fake.trips, self.fake.favorites, self.fake.profiles])
        protected, self.made = pathlib.Path(self.tmp, "protected.json"), pathlib.Path(self.tmp, "stress.json")
        protected.write_text(json.dumps({"accounts": [cp.mark(self.old["id"])]}))
        self.record = pathlib.Path(self.tmp, "record.txt")
        for name, value in (("PROTECTED", protected), ("STRESS_ACCOUNTS", self.made), ("RECORD", self.record)):
            p = mock.patch.object(cp, name, value)
            p.start()
            self.addCleanup(p.stop)

    def run_it(self, practice=True):
        server = cp.load_site((tb, self.keys, self.tmp))
        with cp.Guard("127.0.0.1", "localhost") as guard, cp.keeping_record(practice), cp.Watch(self.fake.url, practice) as self.watch:
            ok, text = quietly(cp.stress, self.keys, server, self.watch)
        self.assertEqual(guard.refused, [])
        self.assertLessEqual(guard.reached, {"127.0.0.1", "localhost"})
        self.assertFalse(any(c[0] == "DELETE" for c in self.fake.calls + self.fake.rest_calls), "nothing may ever be deleted")
        return ok, text

    def others_same(self):
        self.assertEqual({i: json.dumps(self.fake.users[i], sort_keys=True) for i in self.people}, self.people)
        trips = [t for t in self.fake.trips if t["user_id"] in self.people]
        profiles = {i: p for i, p in self.fake.profiles.items() if i in self.people}
        self.assertEqual(json.dumps([trips, [f for f in self.fake.favorites if f[0] in self.people], profiles]), self.theirs)


class Stress(StressBase):
    """The simultaneous-save test: exactly what was approved, a stop at the first surprise, and nothing deleted."""

    def stops(self, text, reason, saves, made=3):
        """One FAIL, the right one; exactly this many saves were tried; the accounts stay."""
        self.assertEqual(len(self.failed(text)), 1, text)
        self.assertIn(reason, self.failed(text)[0])
        self.assertIn(f"saves tried {saves},", text)
        self.assertIn("STOP HERE", text)
        self.assertEqual(len(self.fake.users), 2 + made)
        self.assertIn(f"KEPT  {made} throwaway accounts with their data. Nothing was deleted.", text)

    def test_exactly_what_was_approved(self):
        ok, text = self.run_it()
        self.assertTrue(ok, text)
        self.assertEqual((cp.ROUNDS, cp.AT_ONCE), (25, 20))
        self.assertIn("saves tried 500, accepted 25, conflicts 475, unexpected 0; rounds completed 25 of 25", text)
        self.assertEqual(text.count("  ROUND "), 25)
        self.assertIn("PASS  The final version is exactly 26", text)
        self.others_same()
        new = [i for i in self.fake.users if i not in self.people]
        self.assertEqual(len(new), 3)
        self.assertEqual(json.loads(self.made.read_text())["accounts"], [cp.mark(i) for i in new])
        self.assertEqual(sorted((new.index(t["user_id"]), t["client_id"], t["version"]) for t in self.fake.trips if t["user_id"] in new), [(0, cp.CHECK_TRIP, 26), (1, cp.CHECK_TRIP, 1), (2, cp.CHECK_TRIP, 1)])
        self.assertEqual([self.fake.profiles[i]["display_name"] for i in new], ["Check A", "Check B", "Check C"])
        # every request that could change something, counted by the program and by the service
        self.assertEqual(dict(self.watch.tally), {
            ("POST admin", 200, None): 3, ("POST token", 200, None): 3, ("POST rate_events", 201, None): 3, ("POST trips", 201, 1): 3,
            ("PATCH trips", 200, 1): 25, ("PATCH trips", 200, 0): 475 + 6, ("PATCH profiles", 200, 0): 6, ("POST trips", 403, None): 6})
        for private in ("@example.test", "fake-secret", "sb_publishable_test", self.fake.url, *new, *self.people):
            self.assertNotIn(private, text + self.made.read_text())

    def test_the_real_way_needs_both_locks_open(self):
        for flags in ({}, {"REAL_STRESS_UNLOCKED": True}, {"REAL_CREATING_UNLOCKED": True}, {"REAL_DELETING_UNLOCKED": True, "REAL_STRESS_UNLOCKED": True}):
            with mock.patch.multiple(cp, **flags) if flags else contextlib.nullcontext():
                ok, text = self.run_it(practice=False)
            self.assertIn("This is locked. Nothing was sent.", text)
            self.assertEqual((ok, self.fake.calls, self.fake.rest_calls), (False, [], []))
        with mock.patch.multiple(cp, REAL_STRESS_UNLOCKED=True, REAL_CREATING_UNLOCKED=True):
            ok, text = self.run_it(practice=False)
        self.assertTrue(ok, text)
        noted = self.record.read_text(encoding="utf-8")
        self.assertEqual(noted.count("DATABASE PATCH trips  answer 200, 1 row\n"), 25)
        self.assertEqual(noted.count("DATABASE PATCH trips  answer 200, 0 rows"), 481)
        self.assertNotIn("answer 200, 0 rows", text.split("ROUND  1")[1].split("ROUND 25")[0], "500 lines belong in the record, not on the screen")

    def test_creating_never_allows_deleting(self):
        victim = self.earlier["id"]
        with mock.patch.multiple(cp, REAL_STRESS_UNLOCKED=True, REAL_CREATING_UNLOCKED=True), cp.Watch(self.fake.url) as watch:
            for scope in (contextlib.nullcontext(), watch.testing(cp.Scope())):
                with scope:
                    for path in (f"/auth/v1/admin/users/{victim}", "/rest/v1/rate_events?who=in.(x)", "/rest/v1/trips?user_id=eq.x", "/rest/v1/favorites?user_id=eq.x"):
                        with self.assertRaises(cp.Stop):
                            quietly(cp.ask, self.keys, "DELETE", path, "secret")
        self.assertEqual((self.fake.calls, self.fake.rest_calls), ([], []))
        self.others_same()

    def test_nothing_else_gets_through_even_in_practice(self):
        good = {"email": cp.ADDRESS + "0" * 12 + "@example.com", "password": "x" * 20, "email_confirm": True, "user_metadata": {"display_name": "x"}}
        with cp.Watch(self.fake.url, practice=True) as watch, watch.testing(cp.Scope()) as scope:
            def refused(*a, **k):
                with self.assertRaises(cp.Stop):
                    quietly(cp.ask, self.keys, *a, **k)
            refused("POST", "/auth/v1/admin/users", "secret", body={**good, "email": "someone@example.com"})
            refused("POST", "/auth/v1/admin/generate_link", "secret", body=good)
            refused("PUT", f"/auth/v1/admin/users/{self.old['id']}", "secret", body=good)
            for path in ("signup", "recover", "otp", "logout", "token?grant_type=refresh_token"):
                refused("POST", f"/auth/v1/{path}", body=good)
            refused("POST", "/auth/v1/token?grant_type=password", body={**good, "email": "owner@example.test"})
            for method, table in (("PATCH", "trips"), ("POST", "trips"), ("PATCH", "profiles"), ("POST", "favorites"), ("POST", "reviews")):
                refused(method, f"/rest/v1/{table}", token="someone-elses", body={})
            self.assertEqual((self.fake.calls, self.fake.rest_calls), ([], []))
            for i in range(3):
                quietly(cp.ask, self.keys, "POST", "/auth/v1/admin/users", "secret", body={**good, "email": f"{cp.ADDRESS}{i:012}@example.com"})
            refused("POST", "/auth/v1/admin/users", "secret", body=good)        # a fourth account
            scope.tokens.add("t")
            scope.sent["PATCH trips"] = cp.Scope.MOST["PATCH trips"]
            refused("PATCH", "/rest/v1/trips?x=eq.y", token="t", body={})       # one save more than approved
        self.assertEqual(len(self.fake.users), 5)
        self.others_same()

    def test_anything_odd_about_the_accounts_stops_it_before_it_starts(self):
        def one_more(): self.fake.add_user("surprise@example.test")
        def not_google(): self.fake.users[self.earlier["id"]]["app_metadata"] = {"providers": ["email"]}
        def gone(): self.fake.users.pop(self.old["id"])
        def no_list(): cp.PROTECTED.unlink()
        for change in (one_more, not_google, gone, no_list):
            users = dict(self.fake.users)
            change()
            count = len(self.fake.users)
            ok, text = self.run_it()
            self.assertFalse(ok)
            self.assertIn("Only the two expected accounts are there", self.failed(text)[0])
            self.assertEqual((len(self.fake.users), dict(self.watch.tally)), (count, {}), change.__name__)
            self.fake.users = users
            self.fake.users[self.earlier["id"]]["app_metadata"] = {"provider": "google", "providers": ["google"]}

    def with_database(self, careless):
        real = self.fake.table
        self.fake.table = lambda *a: careless(real, *a)
        return self.run_it()

    def test_a_database_that_loses_saves(self):
        """The whole point: if two saves could both win, it must say so, in the first round."""
        def careless(real, method, table, query, body, token, key):
            if method == "PATCH" and table == "trips":
                query = {k: v for k, v in query.items() if k not in ("version", "data->>saveId")}
            return real(method, table, query, body, token, key)
        _, text = self.with_database(careless)
        self.stops(text, "Round 1: one save accepted, 19 conflicts", 20)

    def test_a_conflict_that_overwrites(self):
        """It says "conflict", but changes the trip all the same."""
        def careless(real, method, table, query, body, token, key):
            status, answer = real(method, table, query, body, token, key)
            if method == "PATCH" and table == "trips" and answer == [] and "version" in query and query["version"] == "eq.3":
                trip = next(t for t in self.fake.trips if t["client_id"] == cp.CHECK_TRIP)
                trip["data"] = {**body["data"], "saveId": trip["data"]["saveId"]}
            return status, answer
        _, text = self.with_database(careless)
        self.assertRegex(self.failed(text)[0], "Round 3: (every device is told the same|the data is right afterwards)")
        self.stops(text, "Round 3", 60)

    def test_one_unexpected_answer_stops_everything(self):
        count = []

        def careless(real, method, table, query, body, token, key):
            if method == "PATCH" and table == "trips" and "version" in query:
                count.append(1)
                if len(count) == 47:
                    return 500, {}
            return real(method, table, query, body, token, key)
        _, text = self.with_database(careless)
        self.stops(text, "Round 3: one save accepted", 60)
        self.assertIn("1 x 503", self.failed(text)[0])
        self.assertIn("unexpected 1;", text)
        self.assertTrue(self.watch.paused)

    def test_someone_elses_data_changing_meanwhile(self):
        def during(round_number, change):
            def careless(real, method, table, query, body, token, key):
                if method == "PATCH" and query.get("version") == f"eq.{round_number}":
                    change()
                return real(method, table, query, body, token, key)
            return careless
        _, text = self.with_database(during(2, lambda: [t for t in self.fake.trips if t["client_id"] == cp.CHECK_TRIP][1].update(name="Oops")))
        self.stops(text, "Round 2: the data is right afterwards  (Check B's trip changed", 40)

    def test_an_existing_account_changing_meanwhile(self):
        def careless(real, method, table, query, body, token, key):
            if method == "PATCH" and query.get("version") == "eq.4":
                self.earlier["last_sign_in_at"] = "now"
            return real(method, table, query, body, token, key)
        _, text = self.with_database(careless)
        self.stops(text, "Round 4: the data is right afterwards  (an account from before this test changed", 80)

    def test_people_who_can_see_or_change_each_other(self):
        def sees(real, method, table, query, body, token, key):
            if method == "GET" and table == "favorites" and token:
                return 200, [{"user_id": self.old["id"]}]
            return real(method, table, query, body, token, key)
        _, text = self.with_database(sees)
        self.stops(text, "Before: nobody sees anyone else's favorites", 0)

    def test_people_who_can_change_each_other(self):
        def changes(real, method, table, query, body, token, key):
            if method == "PATCH" and table == "profiles":
                return 200, [{"id": "x"}]
            return real(method, table, query, body, token, key)
        _, text = self.with_database(changes)
        self.stops(text, "Before: Check B can't rename Check A", 0)

    def test_a_problem_half_way_keeps_everything(self):
        with mock.patch.object(cp.Stress, "same_trip", side_effect=KeyError("something private")):
            ok, text = self.run_it()
        self.stops(text, "Unexpected problem: KeyError", 0)
        self.assertNotIn("something private", text)
        self.others_same()

    def test_no_accounts_no_test(self):
        real = self.fake.answer
        self.fake.answer = lambda method, path, *a: (403, {"error_code": "not_admin"}) if method == "POST" and path.endswith("admin/users") else real(method, path, *a)
        ok, text = self.run_it()
        self.stops(text, "A test account couldn't be made", 0, made=0)
        self.assertEqual(self.fake.rest_calls, [])


class CleaningUp(StressBase):
    """Deletes the three accounts of that test, from an exact list, and nothing else whatever happens."""

    def setUp(self):
        super().setUp()
        p = mock.patch.object(cp, "ROUNDS", 2)
        p.start()
        self.addCleanup(p.stop)
        self.fake.rate = [{"id": 1, "kind": "account-google", "who": "a" * 40, "at": "2026-12-19T20:14:28.132454+00:00"}, {"id": 2, "kind": "account-forgot", "who": "b" * 40, "at": ta.now_text()}]
        ok, text = self.run_it()
        self.assertTrue(ok, text)
        self.new = [i for i in self.fake.users if i not in self.people]
        self.list = pathlib.Path(self.tmp, "inventory.json")
        p = mock.patch.object(cp, "INVENTORY", self.list)
        p.start()
        self.addCleanup(p.stop)
        self.reference, self.preflight, self.after = (pathlib.Path(self.tmp, n) for n in ("reference.json", "preflight.json", "after.json"))
        for name, value in (("REFERENCE", self.reference), ("PREFLIGHT", self.preflight), ("AFTER_TEST", self.after)):
            p = mock.patch.object(cp, name, value)
            p.start()
            self.addCleanup(p.stop)
        answer = self.fake.inventory()
        for file in (self.list, self.reference, self.preflight):
            file.write_text(json.dumps(answer))
        self.after.write_text(json.dumps(answer["approval_d"]))
        self.rates = [dict(r) for r in self.fake.rate[:2]]
        self.fake.calls.clear()
        self.sent = []
        real = self.fake.answer

        def noting(method, path, *a):
            if method not in ("GET", "HEAD"):
                self.sent.append((method, path.split("?")[0]))
            return real(method, path, *a)
        self.fake.answer = noting

    def clean(self, answer=cp.CLEAN_UP_WORDS, practice=True):
        asked = answer if callable(answer) else lambda _="": answer
        with cp.Guard("127.0.0.1") as guard, cp.keeping_record(practice), cp.Watch(self.fake.url, practice) as self.watch, mock.patch("builtins.input", asked):
            ok, text = quietly(cp.clean_up, self.keys, self.watch)
        self.assertEqual(guard.refused, [])
        return ok, text

    def kept(self, left):
        """The others are exactly as they were, and this many throwaway accounts are left."""
        self.others_same()
        self.assertEqual(self.fake.rate[:2], self.rates)
        self.assertEqual([i for i in self.new if i in self.fake.users], self.new[3 - left:])

    def refuses(self, reason):
        ok, text = self.clean()
        self.assertFalse(ok)
        self.assertEqual(len(self.failed(text)), 1, text)
        self.assertIn(reason, self.failed(text)[0])
        self.assertEqual(self.sent, [], "something was sent")
        self.assertIn("accounts deleted: 0 of 3", text)

    def test_exactly_the_list(self):
        ok, text = self.clean()
        self.assertTrue(ok, text)
        self.kept(0)
        self.assertEqual(self.fake.rate, self.rates)
        self.assertEqual((len(self.fake.users), len(self.fake.profiles), len(self.fake.trips), len(self.fake.favorites)), (2, 2, 1, 1))
        self.assertEqual([(m, p.rsplit("/", 1)[1]) for m, p in self.sent], [("DELETE", i) for i in self.new] + [("DELETE", "rate_events")])
        self.assertIn("It keeps: the 2 other accounts, and 2 other rate-limit rows.", text)
        for private in ("owner@", "tester@", "fake-secret", *self.people):
            self.assertNotIn(private, text)
        # and a second time there is nothing it could delete
        self.sent.clear()
        self.refuses("Check A isn't there")
        self.kept(0)

    def test_it_stays_locked(self):
        for flags in ({}, {"REAL_STRESS_UNLOCKED": True, "REAL_CREATING_UNLOCKED": True, "REAL_SIGN_IN_UNLOCKED": True, "REAL_TRIPS_UNLOCKED": True, "REAL_EMAILS_UNLOCKED": True, "REAL_PROFILE_UNLOCKED": True}):
            with mock.patch.multiple(cp, **flags) if flags else contextlib.nullcontext():
                ok, text = self.clean(practice=False)
            self.assertIn("This is locked. Nothing was sent.", text)
            self.assertEqual((ok, self.sent), (False, []))
        self.kept(3)
        self.fake.calls.clear()
        answers = iter(["7", "4"])
        with mock.patch.object(cp, "ask_for_keys", return_value=dict(self.keys)), mock.patch("builtins.input", lambda _="": next(answers)):
            _, text = quietly(cp.main, ["menu"])
        self.assertIn("Locked until approval E. Nothing was done.", text)
        self.assertEqual(self.fake.calls, [])

    def test_the_real_way_with_its_lock_open(self):
        with mock.patch.object(cp, "REAL_DELETING_UNLOCKED", True):
            ok, text = self.clean(practice=False)
        self.assertTrue(ok, text)
        self.kept(0)
        noted = self.record.read_text(encoding="utf-8")
        self.assertEqual((noted.count("SIGN-IN  DELETE admin  answer 200"), noted.count("DATABASE DELETE rate_events  answer 204")), (3, 1))
        for private in (*self.fake.users, *self.new, "@example"):
            self.assertNotIn(private, noted)

    def test_anything_but_the_exact_words_does_nothing(self):
        for words in ("", "yes", "y", "delete", cp.CLEAN_UP_WORDS.upper(), cp.CLEAN_UP_WORDS + "!"):
            ok, text = self.clean(words)
            self.assertIn("Nothing was done.", text)
            self.assertEqual((ok, self.sent), (False, []))
        self.kept(3)

    def test_a_list_that_is_not_exactly_right_is_refused_before_anything_is_asked(self):
        good = self.fake.inventory()
        made = self.made.read_text()

        def change(**k): return {**json.loads(json.dumps(good)), **k}
        def person(n, **k):
            c = change()
            c["accounts"][n].update(k)
            return c
        def row(n, **k):
            c = change()
            c["rate_events"][n].update(k)
            return c
        def trip(n, **k):
            c = change()
            c["trips"][n].update(k)
            return c
        bad = [person(0, id=self.old["id"]), person(1, id=self.earlier["id"]), person(2, id=self.new[0]), person(0, id="x"), person(0, id=self.new[0] + "?"), person(0, email="owner@example.test"), person(0, name="Owner"),
               person(0, providers=["google"]), person(0, created="2026-12-19T00:00:00+00:00"), change(accounts=good["accounts"][:2]), change(accounts=[*good["accounts"], good["accounts"][0]]), change(accounts=[]), change(accounts=good["accounts"][::-1]),
               trip(0, version=4), trip(1, client_id="porto"), trip(1, user=self.earlier["id"]), trip(2, name="TEST 3C5 Porto"), change(trips=good["trips"][:2]), change(trips=[*good["trips"], good["trips"][0]]),
               change(favorites=1), change(ai_runs=1), change(files=1), change(identities=4), change(other_accounts=3), change(other_accounts=1), change(linked_tables=[*good["linked_tables"], "orders c"]),
               row(2, who="a" * 40), row(1, who=good["rate_events"][2]["who"]), row(0, who=good["rate_events"][2]["who"]), row(2, at="2026-12-19T00:00:00+00:00"), row(2, at="nonsense"), change(rate_events=good["rate_events"][:4]), {}, [], None]
        with mock.patch.object(cp, "ask") as asked:
            for n, b in enumerate(bad):
                self.list.write_text(json.dumps(b))
                with self.subTest(n):
                    self.refuses("The clean-up list isn't right")
            self.list.write_text("not json")
            self.refuses("The clean-up list isn't right")
            self.list.write_text(json.dumps(good))
            # the fingerprints must agree too, even if the list and they were changed together
            for ids in ([self.old["id"], *self.new[1:]], [*self.new[:2], self.old["id"]]):
                c = change()
                for a, i in zip(c["accounts"], ids):
                    a["id"] = i
                for t, i in zip(c["trips"], ids):
                    t["user"] = i
                self.list.write_text(json.dumps(c))
                self.made.write_text(json.dumps({"accounts": [cp.mark(i) for i in ids]}))
                self.refuses("an account to keep is on it")
            self.list.write_text(json.dumps(good))
            self.made.write_text(made)
            for file in (self.list, self.made, cp.PROTECTED):
                kept = file.read_text()
                file.unlink()
                self.refuses("is missing")
                file.write_text(kept)
            asked.assert_not_called()
        self.kept(3)

    def test_the_check_before_deleting_must_be_complete_right_and_recent(self):
        """Whatever the read-only query shows that isn't as noted: not one request is sent."""
        good = json.loads(self.preflight.read_text())
        self.assertEqual({p for _, p in cp.verify(self.preflight, self.reference)}, {""})

        def with_(path, value):
            c = json.loads(json.dumps(good))
            *way, last = path
            place = c
            for step in way:
                place = place[step]
            place[last] = value
            return c
        ago = lambda minutes: (ta.datetime.datetime.now(ta.datetime.timezone.utc) - ta.datetime.timedelta(minutes=minutes)).isoformat()
        bad = [(with_(["trips", 0, "version"], 4), ""), (with_(["trips", 1, "user"], self.earlier["id"]), ""), (with_(["trips", 2, "row"], "x"), "Trips"), (with_(["trips"], good["trips"][:2]), ""), (with_(["trips"], None), "complete"),
               (with_(["trip_prints", 0, "print"], "0" * 32), "since the reference"), (with_(["trip_prints", 0, "title"], "my holiday"), "Contents"), (with_(["trip_prints", 0, "title"], "round 1, device 3"), "Contents"),
               (with_(["trip_prints", 1, "as_made"], False), "Contents"), (with_(["trip_prints", 1, "updated"], ta.now_text()), "Times"), (with_(["trip_prints", 0, "updated"], "2030-01-01T00:00:00+00:00"), "Times"),
               (with_(["trip_prints"], good["trip_prints"][:2]), "Contents"), (with_(["profile_prints", 0, "name"], "Someone"), "Profiles"), (with_(["profile_prints", 2, "currency"], "EUR"), "Profiles"), (with_(["profile_prints", 2, "print"], "0" * 32), "since the reference"),
               *((with_(["related", table], count + 1), "No unexpected records") for table, count in cp.RELATED.items()), (with_(["related", "public.orders"], 0), "No unexpected records"), (with_(["related"], {}), "No unexpected records"),
               (with_(["user_tables"], [*good["user_tables"], "public.orders"]), "No other table"), (with_(["trip_links"], ["orders c", "trip_ai_runs c"]), "No other table"), (with_(["linked_tables"], [*good["linked_tables"], "auth.new c"]), "No other table"),
               *((with_(["approval_d", key], "odd"), "right after the test") for key in good["approval_d"]), (with_(["approval_d"], {}), "right after the test"),
               (with_(["rate_events", 0, "at"], ta.now_text()), "Rate-limit rows"), (with_(["rate_events"], good["rate_events"][1:]), "Rate-limit rows"),
               (with_(["checked_at"], ago(31)), "recent"), (with_(["checked_at"], ago(-10)), "recent"), (with_(["checked_at"], "soon"), "recent"), (with_(["checked_at"], None), "complete"),
               ({k: v for k, v in good.items() if k != "related"}, "complete"), ({**good, "extra": 1}, "complete"), ({}, "complete"), ([], "complete"), (None, "complete")]
        with mock.patch.object(cp, "ask") as asked:
            for n, (answer, reason) in enumerate(bad):
                self.preflight.write_text(json.dumps(answer))
                with self.subTest(n, reason=reason):
                    self.refuses(reason)
            self.preflight.write_text("not json")
            self.refuses("can't be read")
            self.preflight.write_text(json.dumps(good))
            for file in (self.preflight, self.reference, self.after):
                kept = file.read_text()
                file.unlink()
                self.refuses("is missing")
                file.write_text(kept)
            asked.assert_not_called()
        self.kept(3)

    def test_the_check_must_still_be_recent_after_the_question(self):
        def answer(_=""):
            c = json.loads(self.preflight.read_text())
            self.preflight.write_text(json.dumps({**c, "checked_at": "2026-12-20T00:00:00+00:00"}))
            return cp.CLEAN_UP_WORDS
        ok, text = self.clean(answer)
        self.assertEqual((ok, self.sent), (False, []))
        self.assertIn("older than 30 minutes", self.failed(text)[0])

    def test_a_database_that_differs_from_the_list_is_left_alone(self):
        a, b = self.new[:2]
        users, rate = {i: json.loads(json.dumps(u)) for i, u in self.fake.users.items()}, [dict(r) for r in self.fake.rate]

        def extra(): self.fake.add_user("surprise@example.test", provider="google")
        def extra_check(): self.fake.add_user(cp.ADDRESS + "0" * 12 + "@example.com")
        def missing(): self.fake.users.pop(b)
        def owner_gone(): self.fake.users.pop(self.old["id"])
        def earlier_gone(): self.fake.users.pop(self.earlier["id"])
        def email(): self.fake.users[a]["email"] = "real.person@example.test"
        def name(): self.fake.users[a]["user_metadata"]["display_name"] = "Someone"
        def google(): self.fake.users[a]["app_metadata"]["providers"] = ["email", "google"]
        def created(): self.fake.users[a]["created_at"] = "2026-12-01T00:00:00Z"
        def row_gone(): self.fake.rate.pop()
        def same_code(): self.fake.rate.append({**self.fake.rate[-1], "at": ta.now_text()})
        for change, reason in ((extra, "accounts to keep"), (extra_check, "accounts to keep"), (missing, "Check B isn't there"), (owner_gone, "accounts to keep"), (earlier_gone, "accounts to keep"),
                               (email, "Check A isn't the account on the list"), (name, "Check A isn't"), (google, "Check A isn't"), (created, "Check A isn't"),
                               (row_gone, "2 of the 3 listed"), (same_code, "same code")):
            change()
            with self.subTest(change.__name__):
                self.refuses(reason)
            self.fake.users, self.fake.rate = {i: json.loads(json.dumps(u)) for i, u in users.items()}, [dict(r) for r in rate]
        for path, answer in (("admin/users", (500, {})), ("admin/users", (200, {"users": "odd"}))):
            self.fake.force[path] = answer
            self.refuses("The list of accounts couldn't be read")
            self.fake.force.clear()
        self.assertEqual(len(self.fake.users), 5)

    def test_only_the_listed_requests_can_be_sent(self):
        listed = cp.read_inventory()
        a, b, c = (f"/auth/v1/admin/users/{i}" for i in self.new)
        rows = "/rest/v1/rate_events?" + cp.rows_query(listed)
        with mock.patch.object(cp, "REAL_DELETING_UNLOCKED", True), cp.Watch(self.fake.url) as watch:
            def refused(*request):
                with self.assertRaises(cp.Stop):
                    quietly(cp.ask, self.keys, *request, "secret")
            others = [("DELETE", f"/auth/v1/admin/users/{i}") for i in self.people] + [("DELETE", "/auth/v1/admin/users"), ("DELETE", "/auth/v1/admin/users/"), ("DELETE", a + "/factors/x"), ("DELETE", a + "?x=y"),
                      ("DELETE", "/rest/v1/rate_events"), ("DELETE", "/rest/v1/rate_events?kind=eq.account-login"), ("DELETE", "/rest/v1/rate_events?at=lt.2030-01-01"), ("DELETE", rows + "&x=y"),
                      ("DELETE", "/rest/v1/trips?client_id=eq." + cp.CHECK_TRIP), ("DELETE", "/rest/v1/profiles"), ("DELETE", "/rest/v1/favorites"), ("DELETE", "/rest/v1/reviews"),
                      ("PUT", a), ("POST", "/auth/v1/admin/users"), ("PATCH", "/rest/v1/trips?id=eq.x"), ("POST", "/rest/v1/rate_events"), ("POST", "/auth/v1/token?grant_type=password")]
            for request in [*(o for o in others if o != ("POST", "/rest/v1/rate_events")), ("DELETE", a), ("DELETE", rows)]:       # (counting a try is normal)
                refused(*request)               # with the lock open, but outside the clean-up itself
            with watch.testing(cp.CleanScope(listed)):
                for request in [*others, ("DELETE", rows)]:
                    refused(*request)           # (the rows come after the accounts, not before)
                self.assertEqual(self.sent, [])
                for path in (a, b, c):
                    self.assertEqual(quietly(cp.ask, self.keys, "DELETE", path, "secret")[0][0], 200)
                    refused("DELETE", path)     # each one once
                self.assertEqual(quietly(cp.ask, self.keys, "DELETE", rows, "secret")[0][0], 204)
                self.assertEqual(self.fake.rate, self.rates)
                refused("DELETE", rows)
        self.assertEqual(len(self.sent), 4)
        self.kept(0)

    def test_the_site_can_never_delete_during_a_test(self):
        server = cp.load_site((tb, self.keys, self.tmp))
        with mock.patch.object(cp, "REAL_DELETING_UNLOCKED", True), cp.Watch(self.fake.url) as watch:
            cp.Door(server, watch)
            r, _ = quietly(lambda: server.app.test_client().post("/api/me/delete", json={}, headers=cp.SAME_SITE))
        self.assertEqual((r.status_code, self.sent), (403, []))

    def failing(self, number, instead):
        """The service, with something wrong at the n-th DELETE."""
        before, count = self.fake.answer, []

        def answer(method, path, *a):
            if method == "DELETE":
                count.append(1)
                if len(count) == number:
                    return instead(lambda: before(method, path, *a))
            return before(method, path, *a)
        self.fake.answer = answer
        return count

    def test_a_failure_half_way_stops_without_trying_again(self):
        count = self.failing(2, lambda real: (500, {}))
        ok, text = self.clean()
        self.assertFalse(ok)
        self.assertEqual(self.failed(text), ["FAIL  Check B is deleted  (answer 500)"])
        self.assertIn("accounts deleted: 1 of 3. Nothing is tried again by itself.", text)
        self.assertEqual(len(count), 2)
        self.kept(2)
        self.assertEqual(len(self.fake.rate), 5)
        self.sent.clear()
        self.refuses("Check A isn't there")             # a later run doesn't go on by itself either

    def test_an_answer_that_is_not_true_is_noticed(self):
        self.failing(1, lambda real: (200, {}))
        ok, text = self.clean()
        self.assertEqual(self.failed(text), ["FAIL  Check A is gone  (answer 200)"])
        self.kept(3)

    def test_too_many_rows_are_noticed(self):
        def one_more(real):
            self.fake.rate.pop(0)
            return real()
        self.failing(4, one_more)
        ok, text = self.clean()
        self.assertEqual(self.failed(text), ["FAIL  Exactly the three listed rate-limit rows are deleted  (other rate-limit rows have changed)"])

    def test_rows_that_stay_are_noticed(self):
        self.failing(4, lambda real: (204, None))
        ok, text = self.clean()
        self.assertEqual(self.failed(text), ["FAIL  Exactly the three listed rate-limit rows are deleted  (3 of the 3 listed rate-limit rows are there)"])

    def test_a_refusal_is_reported_as_one(self):
        self.failing(4, lambda real: (403, {"code": "42501"}))
        ok, text = self.clean()
        self.assertEqual(self.failed(text), ["FAIL  The listed rate-limit rows may be deleted, and nothing was refused  (answer 403 42501)"])
        self.assertEqual(len(self.fake.rate), 5)

    def test_rows_of_the_servers_tables_are_never_asked_back(self):
        """The mistake of 20 December 2026: that also reads "id", so the change itself is refused."""
        seen = []
        real = self.fake.answer
        self.fake.answer = lambda method, path, *a: (seen.append((method, path.split("/")[3], self.fake.prefer)), real(method, path, *a))[1]
        self.assertTrue(self.clean()[0])
        self.assertIn(("DELETE", "rate_events", "return=minimal"), seen)
        self.assertFalse([s for s in seen if s[0] != "GET" and s[1] in cp.SERVER_ONLY and "representation" in s[2]])
        # and the made-up service refuses it as the real one did, without changing anything
        row = dict(self.fake.rate[0])
        request = cp.urllib.request.Request(self.fake.url + "/rest/v1/rate_events?select=kind,who,at&who=eq." + row["who"], method="DELETE", headers={"apikey": "fake-secret", "Prefer": "return=representation"})
        with self.assertRaises(cp.urllib.error.HTTPError) as e:
            cp._opener.open(request)
        self.assertEqual((e.exception.code, json.loads(e.exception.read())["code"]), (403, "42501"))
        self.assertIn(row, self.fake.rate)

    def test_a_change_while_waiting_for_the_answer(self):
        def answer(_=""):
            self.fake.users[self.new[2]]["email"] = "real.person@example.test"
            return cp.CLEAN_UP_WORDS
        ok, text = self.clean(answer)
        self.assertEqual(self.failed(text), ["FAIL  Nothing changed while waiting for your answer  (Check C isn't the account on the list)"])
        self.assertEqual(self.sent, [])

    def test_an_account_to_keep_that_changes_stops_it(self):
        def also(real):
            self.earlier["last_sign_in_at"] = "now"
            return real()
        self.failing(1, also)
        ok, text = self.clean()
        self.assertEqual(self.failed(text), ["FAIL  The other accounts are untouched  (an account to keep has changed)"])
        self.assertEqual(len(self.sent), 0 + len([s for s in self.sent if s[0] == "DELETE"]))
        self.assertEqual([i in self.fake.users for i in self.new], [False, True, True])

    def test_practice_from_the_menu(self):
        answers = iter(["7", "3", "create test accounts", "7", cp.CLEAN_UP_WORDS, "4"])
        with mock.patch.object(cp, "hidden", side_effect=list(cp.PRACTICE_KEYS.values())), mock.patch("builtins.input", lambda _="": next(answers)):
            code, text = quietly(cp.main, ["menu", "--practice"])
        self.assertEqual(code, 0, text)
        self.assertIn("is missing. Nothing was deleted.", text.split("Three throwaway accounts (")[0], "nothing to clean up yet")
        self.assertIn("accounts deleted: 3 of 3", text)
        self.assertIn("Clean-up: 32 of 32 passed", text)


class RealEmails(StressBase):
    """The email test, rehearsed with made-up emails written from the real texts."""
    BASE, OURS = "tester@example.test", "tester+mailtest@example.test"
    FIRST, NEW = "first long phrase 1", "second long phrase 2"

    def setUp(self):
        super().setUp()
        for name, file in (("EMAILS_SENT", "emails.json"), ("EMAIL_STEPS", "steps.json")):
            p = mock.patch.object(cp, name, pathlib.Path(self.tmp, file))
            p.start()
            self.addCleanup(p.stop)
        self.mails = []
        self.fake.site, self.fake.delivered = "http://localhost", self.mails.append
        self.server = cp.load_site((tb, self.keys, self.tmp))

    @contextlib.contextmanager
    def test_site(self, practice=True, base=BASE):
        with cp.Guard("127.0.0.1", "localhost") as guard, cp.keeping_record(practice), cp.Watch(self.fake.url, practice) as self.watch:
            self.door = cp.start_mail_test(self.keys, self.watch, self.server, base)
            self.one, self.two = self.browser("One"), self.browser("Two")
            yield self.door
            self.assertEqual(guard.refused, [])
        self.others_same()
        self.assertFalse(any(c[0] == "DELETE" for c in self.fake.calls + self.fake.rest_calls))
    test_site.__test__ = False

    def browser(self, name):
        client = self.server.app.test_client()
        client.environ_base.update(HTTP_USER_AGENT=name, HTTP_ORIGIN="http://localhost")
        return client

    def api(self, client, path, **body):
        return client.post(path, json=body).status_code

    def signup(self, client=None, email=OURS, password=FIRST):
        return self.api(client or self.one, "/api/signup", name="Test", email=email, password=password)

    def login(self, client, password, email=OURS):
        return self.api(client, "/api/login", email=email, password=password)

    def reload(self, client):
        client.get("/plan", headers={"Sec-Fetch-Mode": "navigate"})
        return client.get("/api/me").get_json()["person"]

    def link(self):
        parts = cp.urllib.parse.urlsplit(self.mails[-1]["link"])
        return parts.path, dict(cp.urllib.parse.parse_qsl(parts.query))

    def open(self, client):
        path, query = self.link()
        return client.get(path, query_string=query).status_code

    def confirm(self, client=None):
        path, query = self.link()
        return (client or self.one).post(path, data=query).status_code

    def choose(self, password, client=None):
        path, query = self.link()
        return (client or self.one).post(path, data={"token_hash": query["token_hash"], "password": password, "again": password}).status_code

    def up_to_signed_in(self):
        self.assertEqual((self.signup(), self.open(self.one), self.confirm(), self.login(self.one, self.FIRST), self.login(self.two, self.FIRST)), (202, 200, 200, 200, 200))

    def the_whole_walk(self):
        self.assertEqual(self.signup(), 202)
        self.assertEqual([m["to"] for m in self.mails], [self.OURS])
        self.assertEqual(self.login(self.one, self.FIRST), 403)
        self.assertEqual(self.open(self.one), 200)
        self.assertEqual(self.confirm(), 200)
        self.assertIsNone(self.reload(self.one), "confirming signs nobody in")
        self.assertEqual(self.confirm(), 400)
        self.assertEqual((self.login(self.one, self.FIRST), self.login(self.two, self.FIRST)), (200, 200))
        self.assertTrue(self.reload(self.one))
        self.assertTrue(self.reload(self.two))
        self.assertEqual(self.signup(self.browser("Three"), password="something else 3"), 202)
        self.assertEqual(self.api(self.one, "/api/password/forgot", email=self.door.account.nobody), 200)
        self.assertEqual(len(self.mails), 1)
        self.assertEqual(self.api(self.one, "/api/password/forgot", email=self.OURS), 200)
        self.assertEqual((len(self.mails), self.link()[0]), (2, "/auth/reset"))
        self.assertEqual(self.open(self.one), 200)
        self.assertTrue(self.reload(self.two), "opening the link changes nothing")
        self.assertEqual(self.choose(self.NEW), 200)
        self.assertIsNone(self.reload(self.two))
        self.assertEqual(self.login(self.one, self.FIRST), 401)
        self.assertEqual(self.choose("third long phrase 3"), 400)
        self.assertEqual(self.login(self.one, self.NEW), 200)

    def test_the_whole_walk(self):
        with self.test_site() as door:
            _, text = quietly(self.the_whole_walk)
            ok, last = quietly(cp.check_mail, door)
        self.assertTrue(ok, text + last)
        self.assertIn("Email test: 20 of 20 passed", last)
        self.assertEqual(list(door.seen), list(cp.MAIL_STEPS), "each step seen, in this order")
        self.assertEqual((door.scope.emails, len(self.mails)), (3, 2), "at most three asked for (one answer was silent), two really sent")
        self.assertEqual(len(self.fake.users), 3)

    def test_the_real_way_records_nothing_private(self):
        with self.assertRaisesRegex(cp.Stop, "locked"), self.test_site(practice=False):
            pass
        self.assertEqual({c[0] for c in self.fake.calls}, {"GET"}, "locked: only looked at")
        with mock.patch.object(cp, "REAL_EMAILS_UNLOCKED", True), self.test_site(practice=False) as door:
            _, text = quietly(self.the_whole_walk)
            self.assertTrue(quietly(cp.check_mail, door)[0])
            private = [*self.fake.users, self.OURS, "tester", door.account.nobody, self.FIRST, self.NEW, *(m["link"].split("token_hash=")[1].split("&")[0] for m in self.mails), "fake-secret", "eyJ"]
        noted = self.record.read_text(encoding="utf-8")
        for p in private:
            self.assertNotIn(p, noted + text)
        self.assertIn("EMAIL  this may send one: at most 3 of 4", noted)

    def test_the_menu_is_locked(self):
        answers = iter(["10", "11", "4"])
        with mock.patch.object(cp, "ask_for_keys", return_value=dict(self.keys)), mock.patch("builtins.input", lambda _="": next(answers)), mock.patch.object(cp, "start_site") as started:
            _, text = quietly(cp.main, ["menu"])
        self.assertIn("Locked until approval F. Nothing was done.", text)
        self.assertIn("First start the email test (10).", text)
        started.assert_not_called()
        self.assertEqual(self.fake.calls, [])

    def test_only_the_test_address(self):
        """Nothing else gets as far as the site's own code, so not even a counting row is written."""
        with self.test_site() as door:
            def tries():
                before = len(self.fake.rate), json.dumps(self.fake.users), [c for c in self.fake.calls if c[0] != "GET"]
                for email in ("owner@example.test", self.BASE, "tester+other@example.test", "tester+mailtest@example.com", "", None, ["x"]):
                    self.assertEqual((self.signup(email=email), self.login(self.one, "x" * 12, email), self.api(self.one, "/api/password/forgot", email=email)), (403, 403, 403), email)
                self.assertEqual((self.signup(email=door.account.nobody), self.login(self.one, "x" * 12, door.account.nobody)), (403, 403))
                for method, path in (("get", "/auth/google"), ("get", "/tool/test-trip"), ("put", "/api/my/trips/t1"), ("delete", "/api/my/trips/t1"), ("put", "/api/my/favorites/kyoto"), ("put", "/api/me"), ("post", "/api/me/delete"), ("post", "/api/reviews"), ("post", "/api/ask")):
                    self.assertEqual(getattr(self.one, method)(path, **({} if method == "get" else {"json": {}})).status_code, 403, path)
                self.assertEqual((len(self.fake.rate), json.dumps(self.fake.users), [c for c in self.fake.calls if c[0] != "GET"]), before)
            quietly(tries)
        self.assertEqual(self.mails, [])

    def test_the_second_guard_too(self):
        """If the site itself asked for something else, it wouldn't be sent either."""
        with self.test_site() as door:
            quietly(self.up_to_signed_in)
            changes = lambda: [c for c in self.fake.calls + self.fake.rest_calls if c[0] != "GET"]
            before, token = changes(), next(iter(door.scope.tokens))
            for method, path, body, t in (("POST", "/auth/v1/signup", {"email": "owner@example.test"}, None), ("POST", "/auth/v1/recover", {"email": "owner@example.test"}, None), ("POST", "/auth/v1/recover", {"email": self.BASE}, None),
                                          ("POST", "/auth/v1/token?grant_type=password", {"email": "owner@example.test"}, None), ("POST", "/auth/v1/token?grant_type=refresh_token", {"refresh_token": "x"}, None), ("POST", "/auth/v1/token?grant_type=pkce", {}, None),
                                          ("PUT", "/auth/v1/user", {"password": "x"}, "someone-elses"), ("PUT", "/auth/v1/user", {"email": "new@example.test"}, token), ("PUT", "/auth/v1/user", {"password": "x", "email": "y"}, token), ("POST", "/auth/v1/logout", {}, "someone-elses"),
                                          ("POST", "/auth/v1/verify", {"type": "magiclink"}, None), ("POST", "/auth/v1/otp", {"email": self.OURS}, None), ("POST", "/auth/v1/resend", {"email": self.OURS}, None), ("POST", "/auth/v1/admin/users", {}, None),
                                          ("DELETE", "/auth/v1/admin/users/" + self.old["id"], {}, None), ("PATCH", "/rest/v1/profiles", {}, token), ("POST", "/rest/v1/trips", {}, token), ("DELETE", "/rest/v1/rate_events", {}, None)):
                with self.assertRaises(cp.Stop, msg=path):
                    quietly(cp.ask, self.keys, method, path, "secret" if "admin" in path or "rate" in path else "publishable", t, body)
            self.assertEqual(changes(), before)

    def test_never_more_than_four_emails_even_after_starting_again(self):
        with self.test_site():
            quietly(self.up_to_signed_in)
            for _ in range(2):
                quietly(self.api, self.one, "/api/password/forgot", email=self.OURS)
        self.server = cp.load_site((tb, self.keys, self.tmp))
        with self.test_site() as door:
            self.assertEqual(door.scope.emails, 3)
            quietly(self.api, self.one, "/api/password/forgot", email=self.OURS)
            self.assertEqual((quietly(self.api, self.one, "/api/password/forgot", email=self.OURS)[0], quietly(self.signup)[0]), (403, 403))
            self.assertEqual(quietly(self.api, self.one, "/api/password/forgot", email=door.account.nobody)[0], 200)
        self.assertEqual(len(self.mails), 4)

    # ---- going on after a stop
    def stopped_after_confirming(self):
        """What happened on 20 December 2026: the link was used in another window, and the tool closed."""
        with self.test_site():
            quietly(lambda: (self.signup(), self.login(self.one, self.FIRST), self.open(self.one), self.confirm()))
        self.server = cp.load_site((tb, self.keys, self.tmp))
        self.ours = next(u for u in self.fake.users.values() if u["email"] == self.OURS)
        self.assertEqual(json.loads(cp.EMAIL_STEPS.read_text()), {"steps": ["signed_up", "too_early", "link_opened", "confirmed"], "created": self.ours["created_at"], "confirmed": self.ours["email_confirmed_at"]})
        self.assertEqual(json.loads(cp.EMAILS_SENT.read_text()), {"at_most": 1})

    def test_going_on_after_a_stop(self):
        self.stopped_after_confirming()
        ours = self.ours["id"]
        with self.test_site() as door:
            self.assertEqual((list(door.seen), door.scope.emails), (["signed_up", "too_early", "link_opened", "confirmed"], 1))
            self.assertIn("Open the same link once more", door.next_step())

            def rest():
                path, query = self.link()
                self.assertEqual(self.one.get(path, query_string={"token_hash": query["token_hash"]}).status_code, 400, "a link without its end")
                self.assertNotIn("used_link", door.seen)
                self.assertEqual((self.open(self.one), self.confirm()), (200, 400))
                self.assertEqual((self.login(self.one, self.FIRST), self.login(self.two, self.FIRST)), (200, 200))
                self.assertTrue(self.reload(self.one))
                self.assertEqual((self.api(self.one, "/api/logout"), self.signup(password="something else 3")), (200, 202))
                self.assertEqual((self.api(self.one, "/api/password/forgot", email=door.account.nobody), self.api(self.one, "/api/password/forgot", email=self.OURS)), (200, 200))
                self.assertEqual((self.open(self.one), self.choose(self.NEW)), (200, 200))
                self.assertIsNone(self.reload(self.two))
                self.assertEqual((self.login(self.one, self.FIRST), self.choose("third long phrase 3"), self.login(self.one, self.NEW)), (401, 400, 200))
            _, text = quietly(rest)
            ok, last = quietly(cp.check_mail, door)
        self.assertTrue(ok, text + last)
        self.assertIn("20 of 20 passed", last)
        self.assertIn("That link wasn't complete", text)
        self.assertEqual((door.scope.emails, len(self.mails), len(self.fake.users)), (3, 2, 3))
        self.assertIn(ours, self.fake.users, "the same account")

    def refuses_to_go_on(self, reason):
        before = len(self.fake.rate), len(self.mails), [c for c in self.fake.calls if c[0] != "GET"]
        with self.assertRaisesRegex(cp.Stop, reason), cp.Guard("127.0.0.1"), cp.Watch(self.fake.url, True) as watch:
            try:
                quietly(cp.start_mail_test, self.keys, watch, self.server, self.BASE)
            finally:
                self.assertIsNone(watch.scope, "nothing may be sent")
        self.assertEqual((len(self.fake.rate), len(self.mails), [c for c in self.fake.calls if c[0] != "GET"]), before)

    def test_going_on_only_with_the_same_account_as_it_was_left(self):
        self.stopped_after_confirming()
        users = {i: json.loads(json.dumps(u)) for i, u in self.fake.users.items()}
        later = ta.now_text()

        def ours(**k): self.fake.users[self.ours["id"]].update(k)
        for change, reason in ((lambda: ours(created_at=later), "isn't the account"), (lambda: ours(email_confirmed_at=None), "state it was left in"), (lambda: ours(email_confirmed_at=later), "state it was left in"),
                               (lambda: ours(app_metadata={"providers": ["email", "google"]}), "email only"), (lambda: ours(created_at="soon"), "can't be read"), (lambda: ours(email="someone@example.test"), "doesn't belong"),
                               (lambda: self.fake.users.pop(self.ours["id"]), "its account isn't there"),
                               (lambda: self.fake.users[self.old["id"]].update(last_sign_in_at=later), "used or changed"), (lambda: self.fake.users[self.old["id"]].update(updated_at=later), "used or changed"),
                               (lambda: self.fake.users[self.earlier["id"]].update(last_sign_in_at=later), "used or changed"), (lambda: self.fake.users[self.earlier["id"]].pop("updated_at"), "can't be read"),
                               (lambda: self.fake.users.pop(self.old["id"]), "aren't both there"), (lambda: self.fake.users.pop(self.earlier["id"]), "aren't both there")):
            change()
            with self.subTest(reason):
                self.refuses_to_go_on(reason)
            self.fake.users = {i: json.loads(json.dumps(u)) for i, u in users.items()}
        self.assertEqual(cp.steps_so_far(cp.MailAccount(self.keys, self.BASE)), ["signed_up", "too_early", "link_opened", "confirmed"])

    def test_going_on_only_with_complete_notes(self):
        self.stopped_after_confirming()
        steps, sent = json.loads(cp.EMAIL_STEPS.read_text()), json.loads(cp.EMAILS_SENT.read_text())
        bad_steps = [({**steps, "steps": s}, r) for s, r in (([], "aren't right"), (["confirmed"], "aren't right"), (["signed_up", "signed_up"], "aren't right"), (["signed_up", "nonsense"], "aren't right"),
                                                             ([*steps["steps"], "changed"], "changed already"), (["signed_up"], "state it was left in"), ([*steps["steps"], "reset_asked"], "number of emails"), (None, "aren't right"), (5, "can't be read"))]
        bad_steps += [({**steps, "created": None}, "can't be read"), ({**steps, "confirmed": None}, "can't be read"), ({"steps": steps["steps"]}, "can't be read"), ([], "can't be read")]
        for answer, reason in bad_steps:
            cp.EMAIL_STEPS.write_text(json.dumps(answer))
            with self.subTest(str(answer)[:60]):
                self.refuses_to_go_on(reason)
        cp.EMAIL_STEPS.write_text("not json")
        self.refuses_to_go_on("can't be read")
        cp.EMAIL_STEPS.unlink()
        self.refuses_to_go_on("is missing")
        cp.EMAIL_STEPS.write_text(json.dumps(steps))
        for answer in ({"at_most": 0}, {"at_most": 5}, {"at_most": "1"}, {"at_most": True}, {}, []):
            cp.EMAILS_SENT.write_text(json.dumps(answer))
            self.refuses_to_go_on("number of emails|can't be read")
        cp.EMAILS_SENT.unlink()
        self.refuses_to_go_on("is missing")
        cp.EMAILS_SENT.write_text(json.dumps(sent))
        self.assertEqual(len(cp.steps_so_far(cp.MailAccount(self.keys, self.BASE))), 4)

    def test_surprises_still_stop_it_after_going_on(self):
        self.stopped_after_confirming()
        with self.test_site():
            path, query = self.link()
            self.fake.links[(query["token_hash"], "email")] = self.ours["id"]
            self.stops(self.confirm, "A used confirmation link worked again")

    def test_signed_in_browsers_are_seen_again(self):
        with self.test_site():
            quietly(lambda: (self.up_to_signed_in(), self.reload(self.one)))
        self.assertIn("stayed_in", json.loads(cp.EMAIL_STEPS.read_text())["steps"])
        self.server = cp.load_site((tb, self.keys, self.tmp))
        with self.test_site() as door:
            self.assertEqual(list(door.seen), ["signed_up", "link_opened", "confirmed"])

    def test_the_real_notes_are_the_four_steps(self):
        """The notes of the stopped run, if they're on this computer."""
        file = ROOT / "backup" / "phase-3c5-email-steps.json"
        if not file.exists():
            self.skipTest("only on the computer where the test was run")
        noted = json.loads(file.read_text(encoding="utf-8"))
        self.assertLessEqual({"signed_up", "too_early", "link_opened", "confirmed"}, set(noted["steps"]))
        self.assertLess(cp.moment(noted["created"]), cp.moment(noted["confirmed"]))

    def test_a_problem_with_sending_stops_it(self):
        for path, status in (("recover", 429), ("recover", 500), ("signup", 500)):
            with self.subTest(path, status=status):
                self.server = cp.load_site((tb, self.keys, self.tmp))
                cp.EMAILS_SENT.unlink(missing_ok=True)
                cp.EMAIL_STEPS.unlink(missing_ok=True)
                self.fake.users = {i: self.fake.users[i] for i in self.people}
                with self.test_site() as door:
                    self.fake.force[path] = (status, {"error_code": "over_email_send_rate_limit"})
                    go = (lambda: self.signup()) if path == "signup" else lambda: self.api(self.one, "/api/password/forgot", email=self.OURS)
                    quietly(go)
                    self.fake.force.clear()
                    self.assertTrue(door.scope.stopped)
                    self.assertEqual((quietly(go)[0], self.mails), (403, []), "not tried again")
                    self.assertFalse(quietly(cp.check_mail, door)[0])

    def test_it_will_not_start_unless_everything_is_as_expected(self):
        good = {"external": {"google": True, "email": True}, "mailer_autoconfirm": False, "disable_signup": False}
        for change in ({"external": {"email": False}}, {"mailer_autoconfirm": True}, {"disable_signup": True}):
            self.fake.force["settings"] = (200, {**good, **change})
            with self.assertRaisesRegex(cp.Stop, "isn't switched on"), self.test_site():
                pass
        self.fake.force.clear()
        for base in ("owner@example.test", "nobody@example.test", self.OURS, "", "x", "a b@example.test"):
            with self.assertRaises(cp.Stop), self.test_site(base=base):
                pass
        extra = self.fake.add_user("surprise@example.test")
        with self.assertRaisesRegex(cp.Stop, "doesn't belong"), self.test_site():
            pass
        del self.fake.users[extra["id"]], self.fake.profiles[extra["id"]]
        cp.PROTECTED.unlink()
        with self.assertRaisesRegex(cp.Stop, "fingerprints"), self.test_site():
            pass
        self.assertEqual({c[0] for c in self.fake.calls}, {"GET"})

    def stops(self, job, reason):
        _, text = quietly(job)
        self.assertIn(f"FAIL  {reason}", text)
        self.assertTrue(self.door.scope.stopped)
        self.assertEqual(quietly(self.login, self.one, self.FIRST)[0], 403, "everything is stopped")
        self.assertFalse(quietly(cp.check_mail, self.door)[0])

    def test_surprises_about_confirming(self):
        with self.test_site():          # opening the link is already enough
            quietly(self.signup)
            next(u for u in self.fake.users.values() if u["email"] == self.OURS)["email_confirmed_at"] = "now"
            self.stops(lambda: self.open(self.one), "Opening the link already confirmed the address")

    def test_surprise_no_confirmation_needed(self):
        with self.test_site():
            quietly(self.signup)
            next(u for u in self.fake.users.values() if u["email"] == self.OURS)["email_confirmed_at"] = "now"
            self.stops(lambda: self.login(self.one, self.FIRST), "Signing in worked before the address was confirmed here")

    def test_surprise_a_link_that_works_twice(self):
        with self.test_site():
            def job():
                self.signup()
                links = dict(self.fake.links)
                self.confirm()
                self.fake.links.update(links)
                self.confirm()
            self.stops(job, "A used confirmation link worked again")

    def test_surprise_the_old_password_still_works(self):
        with self.test_site():
            def job():
                self.up_to_signed_in()
                self.api(self.one, "/api/password/forgot", email=self.OURS)
                self.choose(self.NEW)
                next(u for u in self.fake.users.values() if u["email"] == self.OURS)["password"] = self.FIRST
                self.login(self.one, self.FIRST)
            self.stops(job, "Signing in worked with another password than the new one")

    def test_surprise_still_signed_in_elsewhere(self):
        with self.test_site():
            def job():
                self.up_to_signed_in()
                self.api(self.one, "/api/password/forgot", email=self.OURS)
                real = self.fake.answer
                def keeps(method, path, *a):
                    kept = dict(self.fake.sessions)
                    answer = real(method, path, *a)
                    if path.endswith(("/logout", "/user")):
                        self.fake.sessions.update(kept)
                    return answer
                self.fake.answer = keeps
                self.choose(self.NEW)
                self.reload(self.two)
            self.stops(job, "A browser is still signed in after the new password")

    def test_surprise_an_account_to_keep_changes(self):
        with self.test_site():
            was = self.earlier["last_sign_in_at"]
            self.earlier["last_sign_in_at"] = "now"
            self.stops(self.signup, "an account to keep has changed")
            self.earlier["last_sign_in_at"] = was

    def test_a_link_for_someone_else_signs_nobody_in(self):
        """Even a real link of another account: its session is ended before the site hears of it."""
        self.earlier["email_confirmed_at"] = was = self.earlier["email_confirmed_at"]
        with self.test_site() as door:
            self.fake.links[("f" * 32, "recovery")] = self.old["id"]
            status, text = quietly(lambda: self.one.post("/auth/reset", data={"token_hash": "f" * 32, "password": self.NEW, "again": self.NEW}).status_code)
            self.assertEqual((status, bool(door.scope.stopped), self.fake.sessions), (400, True, {}))
            self.assertIn("REFUSED", text)
            self.old["email_confirmed_at"] = was        # (the made-up service notes it at every link)
            self.assertEqual(json.loads(self.people[self.old["id"]])["password"], self.old["password"])
            self.old["email_confirmed_at"] = json.loads(self.people[self.old["id"]])["email_confirmed_at"]
            self.old["last_sign_in_at"] = json.loads(self.people[self.old["id"]])["last_sign_in_at"]

    def test_wrong_tries_are_not_surprises(self):
        with self.test_site() as door:
            def job():
                self.assertEqual(self.signup(password="short"), 400)
                self.up_to_signed_in()
                self.assertEqual(self.login(self.one, "not it at all"), 401)
                self.api(self.one, "/api/password/forgot", email=self.OURS)
                self.assertEqual(self.choose(self.FIRST), 400, "the same password")
                self.assertEqual(self.one.post("/auth/reset", data={"token_hash": "", "password": self.NEW, "again": self.NEW}).status_code, 200)
                self.assertEqual(self.login(self.one, self.NEW), 200)
            _, text = quietly(job)
            self.assertFalse(door.scope.stopped, text)
            self.assertNotIn("FAIL", text)
            ok, text = quietly(cp.check_mail, door)
        self.assertIsNone(ok)
        self.assertIn("SEEN SO FAR", text)

    def test_the_emails(self):
        """The texts: our own pages, nothing a stranger typed, nothing that's loaded from elsewhere."""
        import re
        for file, link in (("confirm.html", "{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&amp;type=email"), ("reset.html", "{{ .SiteURL }}/auth/reset?token_hash={{ .TokenHash }}&amp;type=recovery")):
            text = (ROOT / "supabase" / "emails" / file).read_text(encoding="utf-8")
            self.assertEqual((re.findall('href="([^"]+)"', text), text.count(link)), ([link], 2))
            self.assertEqual(set(re.findall(r"\{\{.*?\}\}", text)), {"{{ .SiteURL }}", "{{ .TokenHash }}"})
            self.assertIsNone(re.search(r"https?:|<img|<script|<style|<link|src=|url\(|onclick", text))
            self.assertTrue(text.isascii())
            page = self.server.app.test_client().get(link.replace("{{ .SiteURL }}", "").replace("{{ .TokenHash }}", "pkce_" + "a1" * 28).replace("&amp;", "&"))
            self.assertEqual(page.status_code, 200)
            self.assertIn(b"<button", page.data)

    def test_the_queries_for_afterwards(self):
        import re
        code = re.sub(r"'(?:[^']|'')*'", "''", "\n".join(cp.email_query().splitlines()[1:])).lower()
        self.assertTrue(code.startswith("select ") and ";" not in code and code.count("(") == code.count(")"))
        for word in ("insert", "update", "delete", "create", "alter", "drop", "grant", "truncate", "set", "call", "do", "into", "encrypted_password"):
            self.assertIsNone(re.search(rf"\b{word}\b", code), word)
        kept = {"other_accounts": "2 / a", "other_profiles": "2 / b", "other_trips": "1 / c", "other_favorites": "0 / none"}
        new = {"new_accounts": "1", "new_with_test_address": "1", "new_confirmed": "1", "new_with_email_only": "1", "new_profiles": "1", "new_trips": "0", "new_favorites": "0"}
        good = {**kept, **new, "trips_changed_by_someone_else": "0"}
        self.assertEqual(set(good), set(re.findall(r"^  '(\w+)', ", cp.email_query(), re.M)))
        file, after = pathlib.Path(self.tmp, "answer.json"), pathlib.Path(self.tmp, "after.json")
        after.write_text(json.dumps({**kept, "check_trips": "3"}))
        with mock.patch.object(cp, "AFTER_TEST", after):
            def verdict(answer, *more):
                file.write_text(json.dumps(answer))
                return quietly(cp.main, ["check-email", str(file), *more])[0]
            self.assertEqual((verdict(good), verdict({**good, **dict.fromkeys(new, "0")}, "before"), verdict(good, "before")), (0, 1 - 1, 1))
            for k in good:
                self.assertEqual((verdict({**good, k: "9"}), verdict({n: v for n, v in good.items() if n != k})), (1, 1), k)

    def test_practice_from_the_menu(self):
        port, real_start = {}, cp.start_site

        def started(server, _):
            web = real_start(server, 0)
            port["is"] = web.server_port
            return web
        answers = iter(["10", "gita@example.test", "11", "4"])
        with mock.patch.object(cp, "hidden", side_effect=list(cp.PRACTICE_KEYS.values())), mock.patch("builtins.input", lambda _="": next(answers)), mock.patch.object(cp, "start_site", started):
            code, text = quietly(cp.main, ["menu", "--practice"])
        self.assertEqual(code, 0, text)
        self.assertIn("gita+mailtest@example.test", text)
        self.assertIn("SEEN SO FAR  0 of 16 steps", text)


class Staying(ToolBase):
    """It can't reach, or be talked into reaching, anything else."""

    def test_only_what_was_approved_is_unlocked(self):
        flags = {n: v for n, v in vars(cp).items() if n.endswith("_UNLOCKED")}
        self.assertEqual(flags, {"REAL_PROJECT_UNLOCKED": True, "REAL_SIGN_IN_UNLOCKED": False, "REAL_TRIPS_UNLOCKED": False, "REAL_PROFILE_UNLOCKED": False, "REAL_STRESS_UNLOCKED": False, "REAL_CREATING_UNLOCKED": False,
                                 "REAL_DELETING_UNLOCKED": False, "REAL_EMAILS_UNLOCKED": False})

    def test_locked_means_nothing_happens(self):
        with mock.patch.object(cp, "REAL_PROJECT_UNLOCKED", False), mock.patch.object(cp, "ask_for_keys") as asked, mock.patch.object(socket, "getaddrinfo") as looked_up:
            code, text = quietly(cp.main, ["menu"])
        self.assertEqual(code, 1)
        self.assertIn("The real project is locked", text)
        asked.assert_not_called()
        looked_up.assert_not_called()

    def test_guard_refuses_every_other_address(self):
        with cp.Guard("127.0.0.1") as guard:
            for host in ("supabase.com", "accounts.google.com", "8.8.8.8", "::1", "127.0.0.2"):
                with self.assertRaises(OSError):
                    socket.create_connection((host, 443), timeout=1)
            with socket.socket() as s, self.assertRaises(OSError):
                s.connect(("93.184.216.34", 443))
            with socket.socket() as s, self.assertRaises(OSError):
                s.connect_ex(("93.184.216.34", 443))
            socket.create_connection(("127.0.0.1", int(self.fake.url.rsplit(":", 1)[1]))).close()
        self.assertEqual((len(guard.refused), guard.reached), (7, {"127.0.0.1"}))
        self.assertIsNot(socket.getaddrinfo, guard)

    def test_only_the_right_project_and_the_right_keys(self):
        import hashlib
        import hosting
        good = {"SUPABASE_URL": "https://test-project.supabase.co", **LOOKS_REAL}
        with mock.patch.object(hosting, "PREVIEW_DATABASE_HOST_SHA256", hashlib.sha256(b"test-project.supabase.co").hexdigest()):
            cp.check_settings(good, practice=False)
            swapped = {**good, "SUPABASE_PUBLISHABLE_KEY": good["SUPABASE_SECRET_KEY"], "SUPABASE_SECRET_KEY": good["SUPABASE_PUBLISHABLE_KEY"]}
            for bad in ({**good, "SUPABASE_URL": "https://live-project.supabase.co"}, {**good, "SUPABASE_URL": "http://test-project.supabase.co"},
                        {**good, "SUPABASE_URL": "https://test-project.supabase.co.evil.example"}, {**good, "SUPABASE_URL": self.fake.url}, swapped,
                        {**good, "SUPABASE_SECRET_KEY": ""}, {**good, "SUPABASE_SECRET_KEY": "eyJhbGciOi"}):
                with self.assertRaises(cp.Stop) as e:
                    cp.check_settings(bad, practice=False)
                for v in LOOKS_REAL.values():
                    self.assertNotIn(v, str(e.exception))

    def test_practice_refuses_anything_that_could_be_real(self):
        cp.check_settings(self.keys, practice=True)
        for bad in ({**self.keys, **LOOKS_REAL}, {**self.keys, "SUPABASE_SECRET_KEY": LOOKS_REAL["SUPABASE_SECRET_KEY"]},
                    {**self.keys, "SUPABASE_URL": "https://test-project.supabase.co"}):
            with self.assertRaises(cp.Stop):
                cp.check_settings(bad, practice=True)


class WatchBase(ToolBase):
    """Real mode, but with the fake service behind it."""

    def setUp(self):
        super().setUp()
        self.server = cp.load_site((tb, self.keys, self.tmp))
        self.client = self.server.app.test_client()
        self.record = pathlib.Path(self.tmp, "record.txt")
        patches = [mock.patch.object(cp, "RECORD", self.record), mock.patch.object(cp, "REAL_SIGN_IN_UNLOCKED", True), mock.patch.object(cp, "REAL_TRIPS_UNLOCKED", True)]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def during(self, job):
        with cp.keeping_record(False), cp.Watch(self.fake.url) as watch:
            _, text = quietly(job)
        self.assertIsNone(cp._record)
        return watch, text, self.record.read_text(encoding="utf-8")

    def google(self, email="gita@example.test"):
        start = self.client.get("/auth/google?next=/plan")
        back = self.fake.google(start.headers["Location"], email)
        return self.client.get(f"{back.path}?{back.query}")


class Watching(WatchBase):
    """What is noted, refused and stopped."""

    def test_every_write_is_noted_and_nothing_private(self):
        trip = cp.make_trip("test1", "TEST secret plans")

        def job():
            self.assertEqual(self.google().headers["Location"], "/plan")
            base = f"1/{trip['saveId']}"
            cp.put(self.client, trip)
            cp.put(self.client, {**trip, "saveId": "second"}, base)
            self.assertEqual(cp.put(self.client, {**trip, "saveId": "third"}, base)[0], 409)
            self.client.put("/api/my/favorites/kyoto", json={}, headers=cp.SAME_SITE)
            self.client.put("/api/my/favorites/kyoto", json={}, headers=cp.SAME_SITE)
            remove(self.client, "test1", "2/second")
            self.client.post("/api/logout", json={}, headers=cp.SAME_SITE)
        watch, text, record = self.during(job)
        notes = [line.split("WRITE ")[1].split("  ", 1)[1] for line in record.splitlines() if "WRITE " in line]
        self.assertEqual(notes, ["DATABASE POST rate_events  answer 201", "SIGN-IN  POST token pkce  answer 200", "DATABASE POST trips  answer 201, 1 row",
                                 "DATABASE PATCH trips  answer 200, 1 row", "DATABASE PATCH trips  answer 200, 0 rows", "DATABASE POST favorites  answer 201, 1 row",
                                 "DATABASE POST favorites  answer 409", "DATABASE DELETE trips  answer 200, 1 row", "SIGN-IN  POST logout  answer 204"])
        self.assertFalse(watch.paused)
        session = json.dumps(self.fake.refresh)
        for private in ("gita", "secret plans", "test1", "kyoto", "fake-secret", "sb_publishable", "eyJ", self.fake.url, *json.loads(session)):
            self.assertNotIn(private, record)

    def test_a_failed_write_stops_all_others(self):
        def job():
            self.google()
            self.fake.force["rest/trips:POST"] = (500, {})
            self.assertEqual(cp.put(self.client, cp.make_trip("t1", "x"))[0], 503)
            self.fake.force.clear()
            self.assertEqual(cp.put(self.client, cp.make_trip("t1", "x"))[0], 503)
            self.assertEqual(self.client.put("/api/my/favorites/kyoto", json={}, headers=cp.SAME_SITE).status_code, 503)
            self.assertEqual(self.client.get("/api/my/trips").status_code, 200, "reading still works")
        watch, _, record = self.during(job)
        self.assertTrue(watch.paused)
        self.assertEqual((self.fake.trips, self.fake.favorites), ([], []))
        self.assertIn("STOPPED: a database write failed", record)
        self.assertEqual(record.count("NOT SENT"), 2)

    def test_refusals_are_normal_only_while_provoking_them(self):
        def job():
            self.google()
            self.fake.force["rest/trips:POST"] = (403, {"code": "42501"})
            watch = cp.urllib.request.OpenerDirector.open.__closure__[0].cell_contents
            with cp.refusals_are_normal(watch):
                cp.put(self.client, cp.make_trip("t1", "x"))
                self.assertFalse(watch.paused)
                self.fake.force["rest/trips:POST"] = (500, {})
                cp.put(self.client, cp.make_trip("t1", "x"))
                self.assertTrue(watch.paused)
            self.assertFalse(watch.provoking)
        self.during(job)

    def test_what_is_not_approved_yet_is_never_sent(self):
        def job():
            self.google()
            calls = len(self.fake.calls)
            for path, body in (("/api/me/delete", {}), ("/api/signup", {"name": "A", "email": "a@example.test", "password": ta.PASSWORD}), ("/api/password/forgot", {"email": "gita@example.test"})):
                self.assertGreaterEqual(self.client.post(path, json=body, headers=cp.SAME_SITE).status_code, 400)
            self.client.post("/auth/confirm", data={"token_hash": "f" * 32, "type": "email"}, headers=cp.SAME_SITE)
            self.client.post("/auth/reset", data={"token_hash": "f" * 32, "password": ta.PASSWORD, "again": ta.PASSWORD}, headers=cp.SAME_SITE)
            self.assertEqual({c[:2] for c in self.fake.calls[calls:]}, {("GET", "user")})
        _, _, record = self.during(job)
        self.assertEqual([line.split("YET  ")[1] for line in record.splitlines() if "NOT ALLOWED YET" in line],
                         ["SIGN-IN  DELETE admin", "SIGN-IN  POST signup", "SIGN-IN  POST recover", "SIGN-IN  POST verify", "SIGN-IN  POST verify"])
        self.assertEqual(len(self.fake.users), 1)

    def test_the_menu_refuses_the_three_accounts(self):
        answers = iter(["3", "4"])
        with mock.patch.object(cp, "ask_for_keys", return_value=dict(self.keys)), mock.patch("builtins.input", lambda _="": next(answers)):
            code, text = quietly(cp.main, ["menu"])
        self.assertEqual(code, 0)
        self.assertIn("Locked until approval D. Nothing was done.", text)
        self.assertEqual(self.fake.calls, [])

    def test_old_rate_limit_rows_are_not_cleaned_up_meanwhile(self):
        with cp.settings_in_memory(self.keys):
            self.assertEqual(cp.load_site().people.limits.random.random(), 1.0)


class Dedicated(WatchBase):
    """Only the dedicated test account, and never anyone who was there before."""

    def setUp(self):
        super().setUp()
        self.old = self.fake.add_user("owner@example.test", provider="google", name="Owner")
        self.file = pathlib.Path(self.tmp, "protected.json")
        p = mock.patch.object(cp, "PROTECTED", self.file)
        p.start()
        self.addCleanup(p.stop)

    def test_account(self, email="tester@gmail.com"):
        return cp.TestAccount(self.keys, email)
    test_account.__test__ = False

    def watched(self, job, email="tester@gmail.com"):
        test = self.test_account(email)
        with cp.keeping_record(False), cp.Watch(self.fake.url, only=test) as watch:
            result, text = quietly(job, test, watch)
        return result, text, self.record.read_text(encoding="utf-8")

    def test_the_whole_procedure(self):
        before = json.dumps(self.old, sort_keys=True)

        def job(test, watch):
            self.assertEqual(self.google("Tes.ter+x@gmail.com").headers["Location"], "/plan")       # (the same Gmail account, written differently)
            self.assertEqual(self.client.get("/api/me").get_json()["person"]["email"], "Tes.ter+x@gmail.com")
            self.assertTrue(cp.check_account(self.keys, test, watch.tokens))
            self.assertEqual(self.client.post("/api/logout", json={}, headers=cp.SAME_SITE).status_code, 200)
            self.assertIsNone(self.client.get("/api/me").get_json()["person"])
            self.assertTrue(cp.check_signed_out(self.keys, test, watch.tokens))
        _, text, record = self.watched(job)
        self.assertIn("Test account: 14 of 14 passed", text)
        self.assertIn("Signing out: 3 of 3 passed", text)
        self.assertEqual(json.dumps(self.old, sort_keys=True), before)
        for private in ("owner@", "tester", "Tes.ter", self.old["id"], "eyJ", "fake-secret"):
            self.assertNotIn(private, record + text)

    def test_the_wrong_google_account_is_turned_away(self):
        def job(test, watch):
            self.assertEqual(self.google("owner@example.test").headers["Location"], "/login?problem=failed")
            self.assertEqual(self.google("stranger@example.test").headers["Location"], "/login?problem=failed")
            self.assertIsNone(self.client.get("/api/me").get_json()["person"])
            self.assertIsNone(watch.tokens)
            self.assertFalse(cp.check_account(self.keys, test, watch.tokens))
        _, _, record = self.watched(job)
        self.assertEqual(record.count("REFUSED: that isn't the dedicated test account"), 2)
        self.assertEqual(self.fake.sessions, {}, "the wrong sign-in must be ended")
        self.assertEqual((self.fake.trips, self.fake.favorites), ([], []))

    def test_an_existing_address_is_refused_before_anything_starts(self):
        self.fake.add_user("some.one@gmail.com")
        with mock.patch.dict(cp.KNOWN, accounts="2"):
            for email in ("owner@example.test", "OWNER@example.test", "someone+test@gmail.com"):
                with self.assertRaisesRegex(cp.Stop, "belongs to an account that was there before"):
                    self.test_account(email)
        self.assertFalse(self.file.exists())

    def test_unexpected_accounts_stop_it(self):
        self.test_account()
        self.assertEqual(json.loads(self.file.read_text())["accounts"], [cp.mark(self.old["id"])])
        self.assertNotIn("owner", self.file.read_text())
        self.fake.add_user("surprise@example.test")
        with self.assertRaisesRegex(cp.Stop, "neither an old one nor this test account"):
            self.test_account()
        self.fake.users.clear()
        with self.assertRaisesRegex(cp.Stop, "missing"):
            self.test_account()
        self.file.unlink()
        with self.assertRaisesRegex(cp.Stop, "Expected 1 existing account, found 0"):
            self.test_account()
        with self.assertRaisesRegex(cp.Stop, "isn't an email"):
            self.test_account("nonsense")

    def test_the_door_stops_locked_actions_before_any_write(self):
        """Every route of the site that isn't a plain read, tried while signed in."""
        with mock.patch.object(cp, "REAL_TRIPS_UNLOCKED", False), mock.patch.object(cp, "MAX_SIGN_INS", 1):
            def job(test, watch):
                cp.Door(self.server, watch)
                self.google("tester@gmail.com")
                rows, calls, rest, users = len(self.fake.rate), len(self.fake.calls), len(self.fake.rest_calls), json.dumps(self.fake.users, sort_keys=True)
                tried, count = set(), []
                for rule in self.server.app.url_map.iter_rules():
                    for method in rule.methods & {"POST", "PUT", "PATCH", "DELETE"}:
                        path = rule.rule.replace("<trip_id>", "t1").replace("<place_id>", "kyoto")
                        if path in cp.Door.HARMLESS:
                            continue
                        body = {"email": "gita@example.test", "password": ta.PASSWORD, "name": "x", "rating": 5, "text": "A lovely planner to use.", "city": "Porto", "question": "When to go?"}
                        r = self.client.open(path, method=method, json=body, headers={**cp.SAME_SITE, "X-Trip-Version": "new"})
                        self.assertEqual(r.status_code, 403, path)
                        tried.add(path)
                        count.append(path)
                self.assertEqual(self.client.get("/auth/google").status_code, 403, "a second sign-in")
                self.assertLessEqual({"/api/password/forgot", "/api/signup", "/api/login", "/api/me/delete", "/api/reviews", "/api/ask", "/auth/reset", "/auth/confirm", "/api/me"}, tried)
                self.assertEqual((len(self.fake.rate), len(self.fake.calls), len(self.fake.rest_calls), json.dumps(self.fake.users, sort_keys=True)), (rows, calls, rest, users))
                return len(count)
            tried, _, record = self.watched(job)
        self.assertEqual(record.count("(stopped before anything was written)"), tried + 1, "each one is noted, and the second sign-in")
        self.assertGreaterEqual(tried, 12)
        self.assertEqual(sum("WRITE " in line for line in record.splitlines()), 2, "only the sign-in itself")

    def test_harmless_requests_write_nothing(self):
        def job(test, watch):
            cp.Door(self.server, watch)
            for path, body in (("/api/places", {"city": "Porto"}), ("/api/nearby", {"lat": 1, "lon": 1}), ("/api/recommend", {"budget": 500, "days": 3})):
                self.assertEqual(self.client.post(path, json=body, headers=cp.SAME_SITE).status_code, 200)
        _, _, record = self.watched(job)
        self.assertNotIn("WRITE", record)
        self.assertEqual(self.fake.rate, [])

    def test_reloads_are_seen_not_assumed(self):
        def job(test, watch):
            door = cp.Door(self.server, watch)
            page = {"Sec-Fetch-Mode": "navigate"}
            check5 = lambda: cp.check_account(self.keys, test, watch.tokens, door)
            check6 = lambda: cp.check_signed_out(self.keys, test, watch.tokens, door)
            self.google("tester@gmail.com")
            self.client.get("/plan", headers=page)                 # arriving from Google
            self.client.get("/api/me")
            self.assertIsNone(check5(), "no F5 yet")
            self.client.get("/plan", headers=page)
            self.client.get("/api/me")
            self.assertTrue(check5())
            self.assertIsNone(check6(), "not signed out yet")
            self.client.post("/api/logout", json={}, headers=cp.SAME_SITE)
            self.assertIsNone(check6(), "no F5 yet")
            self.client.get("/login", headers=page)
            self.client.get("/api/me")
            self.assertTrue(check6())
        _, text, record = self.watched(job)
        self.assertIn("SEEN  page reloaded after signing in: signed in", record)
        self.assertIn("SEEN  page reloaded after signing out: signed out", record)
        self.assertIn("Test account: 14 of 14 passed", text)
        self.assertIn("Signing out: 3 of 3 passed", text)

    def test_losing_the_sign_in_on_reload_is_a_failure(self):
        def job(test, watch):
            door = cp.Door(self.server, watch)
            self.google("tester@gmail.com")
            self.client.get("/plan")
            self.client.get("/api/me")
            self.client.delete_cookie("driftwise_auth", domain="localhost")
            self.client.get("/plan")
            self.client.get("/api/me")
            self.assertFalse(cp.check_account(self.keys, test, watch.tokens, door))
        _, text, _ = self.watched(job)
        self.assertIn("FAIL  Extra: still signed in after F5", text)

    # ---- the trips and favourites test
    def device(self, name):
        """A browser of its own, signed in as the test account."""
        client = self.server.app.test_client()
        client.environ_base["HTTP_USER_AGENT"] = name
        self.client = client
        self.assertIn(self.google("tester@gmail.com").headers["Location"], ("/plan", "/tool/test-trip"))
        client.get("/api/my/trips")
        return client

    def test_the_trips_procedure(self):
        def job(test, watch):
            door = cp.Door(self.server, watch)
            one = self.device("One")
            self.assertIsNone(cp.check_things(self.keys, test, watch.tokens, door), "nothing to check yet")
            self.assertIn("isn't in the account yet", door.missing())
            self.assertIn("TEST 3C5 Porto", one.get("/tool/test-trip").get_data(as_text=True))
            trip = {**door.make_test_trip(), "saveId": "s1"}
            self.assertEqual(cp.put(one, trip)[0], 200)
            self.assertIn("Only one browser", door.missing())
            self.assertEqual(one.get("/tool/test-trip").headers["Location"], "/plan", "not a second time")
            two = self.device("Two")
            self.assertIsNone(door.missing())
            self.client = self.server.app.test_client()
            self.assertEqual(self.client.get("/auth/google").status_code, 403, "a third sign-in")
            self.assertTrue(cp.check_things(self.keys, test, watch.tokens, door))
            self.assertIn("Choose 8", door.next_step())
            # both browsers change version 1 at the same moment
            edit = lambda title, save: {**trip, "saveId": save, "days": [{**trip["days"][0], "title": title}, trip["days"][1]]}
            door.hold()
            answers = cp.together([lambda: cp.put(one, edit("One", "a"), "1/s1"), lambda: cp.put(two, edit("Two", "b"), "1/s1")])
            self.assertEqual(sorted(a[0] for a in answers), [200, 409])
            self.assertTrue(door.pair)
            self.assertFalse(cp.check_things(self.keys, test, watch.tokens, door), "the loser's version isn't saved yet")
            loser, title = (two, "Two") if answers[0][0] == 200 else (one, "One")
            copy = {**edit(title, "c"), "id": "copy1", "name": "TEST 3C5 Porto (conflicting copy)"}
            self.assertEqual(cp.put(loser, copy)[0], 200)
            self.assertTrue(cp.check_things(self.keys, test, watch.tokens, door))
            for client, method, count in ((one, "put", 1), (two, "delete", 0)):
                self.assertEqual(getattr(client, method)("/api/my/favorites/kyoto", json={}, headers=cp.SAME_SITE).status_code, 200)
                self.assertEqual(len(self.fake.favorites), count)
                self.assertTrue(cp.check_things(self.keys, test, watch.tokens, door))
            self.assertIn("Delete the conflicting copy", door.next_step())
            self.assertEqual(remove(loser, "copy1", "1/c")[0], 200)
            self.assertIn("Sign out", door.next_step())
            self.assertTrue(cp.check_things(self.keys, test, watch.tokens, door))
            self.fake.trips.append({**self.fake.trips[0], "client_id": "copy1"})
            self.assertFalse(cp.check_things(self.keys, test, watch.tokens, door), "a deleted trip that came back")
        _, text, record = self.watched(job)
        self.assertIn("SEEN  a save from each browser, let go at the same moment", record)
        self.assertIn("NOW  2 trips: TEST 3C5 Porto (version 2), TEST 3C5 Porto (conflicting copy) (version 1)", record)
        self.assertEqual({u for u in (t["user_id"] for t in self.fake.trips)} & {self.old["id"]}, set())

    def test_the_first_sign_in_leads_to_the_test_trip(self):
        def job(test, watch):
            door = cp.Door(self.server, watch)
            self.assertEqual(self.google("tester@gmail.com").headers["Location"], "/tool/test-trip")
            cp.put(self.client, door.make_test_trip())
            self.client = self.server.app.test_client()
            self.client.environ_base["HTTP_USER_AGENT"] = "Two"
            self.assertEqual(self.google("tester@gmail.com").headers["Location"], "/plan")
        self.watched(job)

    def test_what_happened_last_time_is_now_explained(self):
        """Two ordinary trips, one in each browser, and no test trip."""
        def job(test, watch):
            door = cp.Door(self.server, watch)
            for name in ("One", "Two"):
                trip = {**door.make_test_trip(), "id": name, "name": "Kyoto trip"}
                self.assertEqual(cp.put(self.device(name), trip)[0], 403)
            self.assertIsNone(cp.check_things(self.keys, test, watch.tokens, door))
            self.assertIn("isn't in the account yet", door.missing())
        _, text, _ = self.watched(job)
        self.assertIn("NOT YET  There is no test trip to check.", text)
        self.assertNotIn("passed", text)

    def test_only_the_test_trip_and_the_test_favourite(self):
        self.fake.trips = [{"user_id": "x", "client_id": "other", "version": 1, "data": {}, "name": "Mine", "updated_at": 0}]

        def job(test, watch):
            door = cp.Door(self.server, watch)
            one = self.device("One")
            good = door.make_test_trip()
            writes = len(self.fake.rest_calls)
            for name in ("Porto", "test 3c5 porto", "TEST 3C5 Porto 2", "", None):
                self.assertEqual(cp.put(one, {**good, "name": name})[0], 403, name)
            self.assertEqual(remove(one, "other", "1/")[0], 403)
            for place in ("porto", "kyoto2"):
                for method in ("put", "delete"):
                    self.assertEqual(getattr(one, method)(f"/api/my/favorites/{place}", json={}, headers=cp.SAME_SITE).status_code, 403)
            self.assertEqual(one.put("/api/me", json={"name": "x"}, headers=cp.SAME_SITE).status_code, 403)
            self.assertEqual(len(self.fake.rest_calls), writes)
            for i in range(4):
                self.assertEqual(cp.put(one, {**good, "id": f"t{i}"})[0], 200)
            self.assertEqual(cp.put(one, {**good, "id": "t9"})[0], 403, "a fifth trip")
        self.watched(job)
        self.assertIn("other", [t["client_id"] for t in self.fake.trips])

    def test_a_save_that_stays_alone_is_let_go(self):
        def job(test, watch):
            door = cp.Door(self.server, watch)
            one = self.device("One")
            door.hold()
            with mock.patch.object(cp, "HOLD_SECONDS", 0.2):
                self.assertEqual(cp.put(one, door.make_test_trip())[0], 200)
            self.assertEqual((door.pair, door.holding), (False, False))
        _, _, record = self.watched(job)
        self.assertIn("only one save arrived in time", record)

    def test_a_lost_version_is_noticed(self):
        def job(test, watch):
            door = cp.Door(self.server, watch)
            one, two = self.device("One"), self.device("Two")
            trip = {**door.make_test_trip(), "saveId": "s1"}
            cp.put(one, trip)
            door.pair, door.titles = True, {1: "One", 2: "Two"}
            self.assertFalse(cp.check_things(self.keys, test, watch.tokens, door))
        _, text, _ = self.watched(job)
        self.assertEqual(len(self.failed(text)), 2, text)

    def test_seeing_someone_else_is_noticed(self):
        real = self.fake.table

        def careless(method, table, query, body, token, key):
            if table == "profiles" and method == "GET" and token:
                return 200, [{"id": i} for i in self.fake.profiles]
            return real(method, table, query, body, token, key)

        def job(test, watch):
            self.google("tester@gmail.com")
            self.fake.table = careless
            self.assertFalse(cp.check_account(self.keys, test, watch.tokens))
        _, text, _ = self.watched(job)
        self.assertEqual([f.split("  ")[1] for f in self.failed(text)], ["It sees one profile: its own", "Asking for an existing account's data by its id gives nothing"])

    def test_a_sign_out_that_did_nothing_is_noticed(self):
        def job(test, watch):
            self.google("tester@gmail.com")
            self.assertFalse(cp.check_signed_out(self.keys, test, watch.tokens))
        _, text, _ = self.watched(job)
        self.assertEqual(len(self.failed(text)), 2)

    def test_trips_stay_locked_on_their_own(self):
        def job(test, watch):
            self.google("tester@gmail.com")
            with mock.patch.object(cp, "REAL_TRIPS_UNLOCKED", False):
                self.assertEqual(cp.put(self.client, cp.make_trip("t", "x"))[0], 503)
                self.assertEqual(self.client.put("/api/my/favorites/kyoto", json={}, headers=cp.SAME_SITE).status_code, 503)
                self.assertEqual(self.client.put("/api/me", json={"name": "x"}, headers=cp.SAME_SITE).status_code, 503)
        self.watched(job)
        self.assertEqual((self.fake.trips, self.fake.favorites), ([], []))

    def test_the_menu_keeps_the_next_steps_locked(self):
        answers = iter(["2", "5", "7", "4"])
        with mock.patch.object(cp, "REAL_SIGN_IN_UNLOCKED", False), mock.patch.object(cp, "ask_for_keys", return_value=dict(self.keys)), \
                mock.patch("builtins.input", lambda _="": next(answers)), mock.patch.object(cp, "start_site") as started:
            code, text = quietly(cp.main, ["menu"])
        self.assertEqual(code, 0)
        self.assertIn("starting the site hasn't been approved yet", text)
        started.assert_not_called()
        self.assertEqual(self.fake.calls, [])

    def test_practice_run_from_the_menu(self):
        """Everything from the menu, with a made-up Google, as a rehearsal."""
        import re
        port = {}
        browser = cp.urllib.request.build_opener(cp.urllib.request.HTTPCookieProcessor())
        real_start = cp.start_site

        def started(server, _):
            web = real_start(server, 0)
            port["is"] = web.server_port
            return web

        def visit(path, data=None):
            url = f"http://localhost:{port['is']}"
            request = cp.urllib.request.Request(url + path, data=data, headers={"Origin": url, "Content-Type": "application/json"})
            return browser.open(request, timeout=10)

        def answers():
            yield "2"
            yield "gita@example.test"
            self.assertTrue(visit("/auth/google?next=/plan").url.endswith("/plan"))
            self.assertIn("gita@example.test", visit("/api/me").read().decode())
            yield "5"
            visit("/api/logout", b"{}")
            yield "6"
            yield "4"
        go = answers()
        with mock.patch.object(cp, "hidden", side_effect=list(cp.PRACTICE_KEYS.values())), mock.patch("builtins.input", lambda _="": next(go)), mock.patch.object(cp, "start_site", started):
            code, text = quietly(cp.main, ["menu", "--practice"])
        self.assertEqual(code, 0, text)
        for line in ("Test account: 14 of 14 passed", "Signing out: 3 of 3 passed"):
            self.assertIn(line, text)
        self.assertIsNone(re.search("code=|state=", text))


class Secrets(ToolBase):
    def test_keys_are_not_options(self):
        _, text = quietly(lambda: self.assertRaises(SystemExit, cp.main, ["menu", "--practice", "--secret-key", "x"]))
        self.assertIn("unrecognized arguments", text)

    def test_no_hidden_typing_no_question(self):
        with mock.patch.object(cp.getpass, "getpass") as asked, mock.patch.object(sys, "stdin", io.StringIO("x")):
            with self.assertRaisesRegex(cp.Stop, "real window"):
                cp.hidden("Key: ")
        asked.assert_not_called()
        with mock.patch.object(cp, "real_window", return_value=True), mock.patch.object(cp.getpass, "getpass", side_effect=cp.getpass.GetPassWarning):
            with self.assertRaisesRegex(cp.Stop, "can't hide"):
                cp.hidden("Key: ")

    def test_keys_leave_the_environment_again(self):
        os.environ["SUPABASE_URL"] = "before"
        os.environ.pop("SUPABASE_SECRET_KEY", None)
        with self.assertRaises(ZeroDivisionError), cp.settings_in_memory({**self.keys}):
            self.assertEqual(os.environ["SUPABASE_SECRET_KEY"], "fake-secret")
            1 / 0
        self.assertEqual(os.environ["SUPABASE_URL"], "before")
        self.assertNotIn("SUPABASE_SECRET_KEY", os.environ)

    def test_the_site_accepts_settings_from_memory(self):
        """The way real mode will load the site: the normal server.py, with no file."""
        with cp.settings_in_memory(self.keys):
            self.assertEqual(cp.load_site().hosting.account_mode(), "supabase")
        os.environ.pop("SUPABASE_PUBLISHABLE_KEY", None)
        with self.assertRaisesRegex(cp.Stop, "accounts are off"):
            cp.load_site()

    def test_unexpected_problems_never_show_details(self):
        with mock.patch.object(cp, "menu", side_effect=RuntimeError("holds " + LOOKS_REAL["SUPABASE_SECRET_KEY"])):
            code, text = quietly(cp.main, ["menu", "--practice"])
        self.assertEqual((code, "unexpected problem (RuntimeError)" in text, "MadeUp" in text), (1, True, False))

    def test_clipboard_is_emptied_only_for_real_keys(self):
        with mock.patch.object(cp, "empty_clipboard") as emptied, mock.patch.object(cp, "hidden", side_effect=list(cp.PRACTICE_KEYS.values())):
            quietly(cp.ask_for_keys, True, self.fake.url)
            emptied.assert_not_called()
        with mock.patch.object(cp, "empty_clipboard") as emptied, mock.patch.object(cp, "hidden", side_effect=list(LOOKS_REAL.values())), \
                mock.patch("builtins.input", return_value="https://x.supabase.co"), mock.patch.object(cp, "check_settings"):
            _, text = quietly(cp.ask_for_keys, False)
        self.assertEqual(emptied.call_count, 2)
        self.assertNotIn("MadeUp", text)

    def test_a_slip_with_the_keys_can_be_corrected(self):
        record = pathlib.Path(self.tmp, "record.txt")
        good = list(LOOKS_REAL.values())
        typed = ["\x16", good[0], good[1] * 2, *good]      # Ctrl+V that didn't paste; then pasted twice; then right
        with mock.patch.object(cp, "RECORD", record), mock.patch.object(cp, "real_window", return_value=True), mock.patch.object(cp, "empty_clipboard"), \
                mock.patch.object(cp, "hidden", side_effect=typed), mock.patch("builtins.input", return_value="https://x.supabase.co"), \
                mock.patch("hosting._is_preview_database", return_value=True), cp.keeping_record(False), cp.Guard() as guard:
            keys, text = quietly(cp.ask_for_keys, False)
        self.assertEqual([keys[k] for k in LOOKS_REAL], good)
        self.assertEqual((guard.refused, guard.reached), ([], set()), "nothing is contacted while asking")
        noted = record.read_text(encoding="utf-8")
        self.assertIn("Only 1 characters of the publishable key arrived", noted)
        self.assertIn("The secret key was pasted more than once", noted)
        self.assertNotIn("MadeUp", noted + text)

    def test_giving_up_is_noted_with_the_reason(self):
        record = pathlib.Path(self.tmp, "record.txt")
        with mock.patch.object(cp, "RECORD", record), mock.patch.object(cp, "real_window", return_value=True), mock.patch.object(cp, "empty_clipboard"), \
                mock.patch.object(cp, "hidden", return_value="short"), mock.patch("builtins.input", return_value="https://x.supabase.co"):
            code, _ = quietly(cp.main, ["menu"])
        self.assertEqual(code, 1)
        self.assertEqual(record.read_text(encoding="utf-8").count("NOT RIGHT YET"), 2)
        self.assertIn("STOPPED: Only 5 characters", record.read_text(encoding="utf-8"))

    def test_the_sites_log_leaves_out_one_time_codes(self):
        server = cp.load_site((tb, self.keys, self.tmp))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            web = cp.start_site(server, 0)
            url = f"http://127.0.0.1:{web.server_port}/auth/callback?code=one-time-code&state=hidden-state"
            with contextlib.suppress(Exception):
                cp._opener.open(url, timeout=5).read()
            for _ in range(50):
                if "site:" in out.getvalue():
                    break
                time.sleep(0.02)
            web.shutdown()
            web.server_close()
        self.assertEqual(out.getvalue().strip(), "site: GET /auth/callback 303")

    def test_the_script_only_hands_over(self):
        """The PowerShell part never touches a key."""
        text = (ROOT / "tools" / "start_preview.ps1").read_text(encoding="ascii")
        code = "\n".join(line for line in text.splitlines() if not line.startswith("#"))
        for word in ("Read-Host", "$env:", "Out-File", "Set-Content", "Add-Content", "SecureString", "Transcript", "supabase", "key"):
            self.assertNotIn(word.lower(), code.lower())


class State(unittest.TestCase):
    def state(self, **change):
        return {**{n: "0" for n in cp.STATE}, **cp.KNOWN, "constraints_server": "9 / 0123456789ab",
                "indexes_server": "3 / 0123456789ab", **change}

    def test_the_query_only_reads(self):
        import re
        query = cp.state_query()
        code = re.sub(r"'(?:[^']|'')*'", "''", "\n".join(query.splitlines()[1:])).lower()
        self.assertTrue(code.startswith("select "))
        self.assertNotIn(";", query)
        self.assertEqual(code.count("("), code.count(")"))
        for word in ("insert", "update", "delete", "create", "alter", "drop", "grant", "revoke", "truncate", "set", "call", "do", "copy", "into", "nextval", "setval"):
            self.assertIsNone(re.search(rf"\b{word}\b", code), word)
        for private in ("display_name", "encrypted_password", "raw_user_meta_data", "data::"):
            self.assertNotIn(private, query)

    def test_the_owners_query_only_reads(self):
        import re
        query = cp.owners_query()
        code = re.sub(r"'(?:[^']|'')*'", "''", "\n".join(query.splitlines()[1:])).lower()
        self.assertTrue(code.startswith("select "))
        self.assertNotIn(";", query)
        self.assertEqual(code.count("("), code.count(")"))
        for word in ("insert", "update", "delete", "create", "alter", "drop", "grant", "truncate", "set", "call", "do", "into", "email"):
            self.assertIsNone(re.search(rf"\b{word}\b", code), word)

    def test_the_stress_query_only_reads(self):
        import re
        for query in (cp.stress_query(), cp.inventory_query()):
            self.only_reads(query)

    def only_reads(self, query):
        import re
        code = re.sub(r"'(?:[^']|'')*'", "''", "\n".join(query.splitlines()[1:])).lower()
        self.assertTrue(code.startswith("select "))
        self.assertNotIn(";", query)
        self.assertEqual(code.count("("), code.count(")"))
        for word in ("insert", "update", "delete", "create", "alter", "drop", "grant", "truncate", "set", "call", "do", "into", "nextval", "setval", "encrypted_password"):
            self.assertIsNone(re.search(rf"\b{word}\b", code), word)

    def test_expected_changes(self):
        ok, text = quietly(cp.compare, self.state(), self.state(accounts="2", trips="1"), expected={"accounts": "2", "trips": "1"})
        self.assertTrue(ok, text)
        for change, expected in (({"accounts": "3"}, {"accounts": "2"}), ({"accounts": "2", "policies": "9 / 0"}, {"accounts": "2"}), ({}, {"trips": "1"})):
            self.assertFalse(quietly(cp.compare, self.state(), self.state(**change), expected=expected)[0])
        self.assertEqual(quietly(cp.main, ["compare", "a", "b", "--expect", "nonsense=1"])[0], 1)

    def test_compare(self):
        ok, text = quietly(cp.compare, self.state(), self.state(rate_events="7", rate_events_counter="50", reviews_counter="1"))
        self.assertTrue(ok, text)
        for change in ({"policies": "10 / ffffffffffff"}, {"functions": "6 / d5e77e9620fd"}, {"trips": "1"}, {"accounts": "2"}, {"check_accounts": "1"},
                       {"permissions_personal": "ffffffffffff"}, {"migrations": "0000,0001"}, {"tables": "trips"}):
            ok, text = quietly(cp.compare, self.state(), self.state(**change))
            self.assertEqual((ok, text.count("FAIL")), (False, 1), change)
        ok, text = quietly(cp.compare, self.state(rate_events="9"), self.state())
        self.assertFalse(ok)

    def test_saved_answers_hold_nothing_personal(self):
        good = self.state()
        self.assertEqual(cp.read_state(json.dumps(good)), good)
        for bad in ("", "[]", "{}", json.dumps({**good, "extra": "1"}), json.dumps({**good, "accounts": "someone@example.test"}),
                    json.dumps({**good, "tables": "trips; drop"}), json.dumps({**good, "trips": 3})):
            with self.assertRaises(cp.Stop):
                cp.read_state(bad)

    def test_from_files(self):
        with tempfile.TemporaryDirectory() as folder:
            a, b = pathlib.Path(folder, "a.json"), pathlib.Path(folder, "b.json")
            a.write_text(json.dumps(self.state()))
            b.write_text(json.dumps(self.state(trips="3")))
            self.assertEqual([quietly(cp.main, ["compare", *map(str, f)])[0] for f in ([a], [a, a], [a, b], [b], [a, "missing"], [])], [0, 0, 1, 1, 1, 1])


@unittest.skipUnless(os.name == "nt", "checks a Windows window")
class RealWindow(unittest.TestCase):
    """Starts the script in a real (invisible) window, types the practice keys on its
    keyboard, and reads its screen: what's typed must not appear there."""

    def test_the_whole_script(self):
        before = {p: p.stat().st_mtime_ns for p in ROOT.rglob("*") if p.is_file() and not {"node_modules", ".git", "__pycache__"} & set(p.parts)}
        driver = subprocess.run([sys.executable, "-B", str(HERE / "window_driver.py")], capture_output=True, text=True, timeout=180, creationflags=subprocess.CREATE_NO_WINDOW)
        self.assertEqual(driver.returncode, 0, driver.stderr[-1500:])
        seen = json.loads(driver.stdout)
        screen = seen["screen"]
        self.assertIn("received, 19 characters", screen)
        self.assertIn("received, 11 characters", screen)
        self.assertIn("19 of 19 passed", screen)
        self.assertIn("saves tried 500, accepted 25, conflicts 475, unexpected 0; rounds completed 25 of 25", screen)
        self.assertIn("keeping people apart: 49 of 49 passed", screen)
        self.assertIn("The keys are forgotten.", screen)
        self.assertEqual(seen["exit"], 0)
        # (the practice keys are shown once, in the greeting; typing them adds nothing)
        self.assertEqual((screen.count("sb_publishable_test"), screen.count("fake-secret")), (1, 1))
        self.assertEqual(seen["wrong_key"], {"refused": True, "shown": 0})
        self.assertEqual(set(seen["addresses"]) - {"127.0.0.1", "::1"}, set(), "it opened a connection to another address")
        self.assertFalse(seen["history"], "something typed is in PowerShell's list of earlier commands")
        after = {p: p.stat().st_mtime_ns for p in ROOT.rglob("*") if p.is_file() and not {"node_modules", ".git", "__pycache__"} & set(p.parts)}
        self.assertEqual({str(p) for p in after if before.get(p) != after[p]}, set(), "it wrote a file in the project")


if __name__ == "__main__":
    unittest.main(verbosity=2)
