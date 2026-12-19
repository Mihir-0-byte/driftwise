# tests/test_trips.py
# Checks profiles, trips and the email confirmation page with Supabase accounts
# (trips.py, auth.py) against the FAKE Supabase in test_auth.py. The fake follows
# our migrations, but it isn't Postgres: real parallel saves still have to be
# tested on the driftwise-preview project (docs/ACCOUNTS.md).
#
# Run from the project folder:   python -m unittest discover -s tests -v

import concurrent.futures
import pathlib
import sys
import threading
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import test_auth as ta  # noqa: E402
import test_backend as tb  # noqa: E402


def trip(id="t1", save="s1", **more):
    return {"id": id, "name": "Porto trip", "destination": "Porto", "country": "Portugal", "startDate": "2027-03-01",
            "endDate": "2027-03-04", "travellers": 2, "budget": 900.5, "currency": "EUR", "days": [{"title": "Day 1"}],
            "updatedAt": "2026-12-20T00:00:00Z", "saveId": save, **more}


class TripsBase(ta.AuthBase):
    def setUp(self):
        super().setUp()
        self.asha = self.fake.add_user("asha@example.test")
        self.login()

    def base(self, version):
        """In these tests the save that makes version N is normally called "sN"."""
        return f"{version}/s{version}" if isinstance(version, int) else version

    def put(self, body, version="new", client=None, id=None):
        headers = {**tb.ORIGIN, **({"X-Trip-Version": self.base(version)} if version is not None else {})}
        return (client or self.client).put(f"/api/my/trips/{id or body.get('id')}", json=body, headers=headers)

    def remove(self, id, version, client=None):
        return (client or self.client).delete(f"/api/my/trips/{id}", json={}, headers={**tb.ORIGIN, "X-Trip-Version": self.base(version)})

    def all(self, client=None):
        return (client or self.client).get("/api/my/trips").get_json()

    def is_(self, r, status, code=None):
        self.assertEqual((r.status_code, r.get_json().get("code")), (status, code), r.get_data(as_text=True)[:200])
        return r.get_json()


class Profiles(TripsBase):
    def test_name_comes_from_the_profile(self):
        self.fake.profiles[self.asha["id"]]["display_name"] = "Asha K"
        self.assertEqual(self.me(), {"id": self.asha["id"], "name": "Asha K", "email": "asha@example.test",
                                     "currency": "USD", "password": True, "google": False})
        self.assertEqual(self.login().get_json()["person"]["name"], "Asha K")

    def test_sign_in_survives_a_missing_or_unreadable_profile(self):
        self.fake.force["rest/profiles"] = (500, {})
        self.assertEqual(self.me()["name"], "Asha")
        self.fake.force.clear()
        self.fake.profiles.clear()
        self.assertEqual(self.me()["name"], "Asha")
        self.assertIn("no profile row", self.log.getvalue())

    def test_the_old_people_table_and_secret_key_are_never_used(self):
        self.put(trip())
        self.all()
        self.remove("t1", 1)
        self.assertEqual({c[1] for c in self.fake.rest_calls}, {"profiles", "trips"})
        self.assertEqual({c[3] for c in self.fake.rest_calls}, {ta.PUBLISHABLE})
        self.assertFalse((pathlib.Path(self.tmp) / "people.db").exists())


class Trips(TripsBase):
    def test_create_read_update_delete(self):
        self.assertEqual(self.all(), {"trips": [], "versions": {}})
        self.assertEqual(self.is_(self.put(trip()), 200), {"ok": True, "version": 1})
        self.assertEqual(self.all(), {"trips": [trip()], "versions": {"t1": 1}})
        row, = self.fake.trips
        self.assertEqual([row[k] for k in ("name", "destination", "country", "start_date", "end_date", "travellers", "budget", "currency")],
                         ["Porto trip", "Porto", "Portugal", "2027-03-01", "2027-03-04", 2, 900.5, "EUR"])
        self.assertEqual(self.is_(self.put(trip(save="s2", name="Porto!"), 1), 200)["version"], 2)
        self.assertEqual(self.all()["trips"][0]["name"], "Porto!")
        self.is_(self.remove("t1", 2), 200)
        self.assertEqual(self.all()["trips"], [])

    def test_stale_save_changes_nothing_and_returns_the_newer_copy(self):
        self.put(trip())
        self.put(trip(save="s2", name="Newer"), 1)
        answer = self.is_(self.put(trip(save="s3", name="Stale"), 1), 409, "conflict")
        self.assertEqual((answer["trip"]["name"], answer["version"]), ("Newer", 2))
        self.is_(self.put(trip(save="s4", name="Also new")), 409, "conflict")       # "new" never overwrites either
        self.assertEqual(self.all()["trips"][0]["name"], "Newer")

    def test_the_version_is_required(self):
        self.put(trip())
        for bad in (None, "", "x", "1", "-1/s1", "1.5/s1", "1/s1 or 1=1", "1/s1&version=gt.0", "9" * 12 + "/s1"):
            self.is_(self.put(trip(save="s9", name="No version"), bad), 428, "version_needed")
        self.assertEqual(self.all()["trips"][0]["name"], "Porto trip")

    def test_twelve_devices_saving_at_once(self):
        self.put(trip())
        browsers = [self.new_browser(self.client) for _ in range(12)]
        ready = threading.Barrier(12)

        def go(i):
            ready.wait()
            return self.put(trip(save=f"d{i}", name=f"Device {i}"), 1, browsers[i])
        with concurrent.futures.ThreadPoolExecutor(12) as pool:
            answers = list(pool.map(go, range(12)))
        self.assertEqual(sorted(r.status_code for r in answers), [200] + [409] * 11)
        winner = next(i for i, r in enumerate(answers) if r.status_code == 200)
        self.assertEqual(self.all()["trips"][0]["name"], f"Device {winner}")
        self.assertEqual({r.get_json()["trip"]["name"] for r in answers if r.status_code == 409}, {f"Device {winner}"})
        self.assertEqual(self.fake.trips[0]["version"], 2)

    def test_creating_the_same_trip_at_once(self):
        browsers = [self.new_browser(self.client) for _ in range(8)]
        with concurrent.futures.ThreadPoolExecutor(8) as pool:
            codes = [r.status_code for r in pool.map(lambda i: self.put(trip(save=f"d{i}"), "new", browsers[i]), range(8))]
        self.assertEqual(sorted(codes), [200] + [409] * 7)
        self.assertEqual(len(self.fake.trips), 1)

    def test_lost_answers(self):
        self.fake.lose = [("POST", "/trips")]
        self.is_(self.put(trip()), 503)
        self.assertEqual(len(self.fake.trips), 1, "the save did happen")
        self.assertEqual(self.is_(self.put(trip()), 200)["version"], 1)             # the same save again: not a conflict
        self.fake.lose = [("PATCH", "/trips")]
        self.is_(self.put(trip(save="s2", name="B"), 1), 503)
        self.assertEqual(self.is_(self.put(trip(save="s2", name="B"), 1), 200)["version"], 2)
        self.fake.lose = [("DELETE", "/trips")]
        self.is_(self.remove("t1", 2), 503)
        self.is_(self.remove("t1", 2), 200)

    def test_repeated_requests_are_harmless(self):
        for _ in range(3):
            self.assertEqual(self.is_(self.put(trip()), 200)["version"], 1)
        for _ in range(3):
            self.assertEqual(self.is_(self.put(trip(save="s2"), 1), 200)["version"], 2)
        self.assertEqual(len(self.fake.trips), 1)

    def test_a_save_without_an_id_is_never_taken_for_a_repeat(self):
        body = trip()
        del body["saveId"]
        self.put(body)
        self.is_(self.put({**body, "name": "Other"}), 409, "conflict")

    def test_deleted_trips_stay_deleted(self):
        self.put(trip())
        self.is_(self.remove("t1", 1), 200)
        self.is_(self.put(trip(save="s2", name="From an old phone"), 1), 410, "deleted")
        self.assertEqual(self.fake.trips, [])

    def test_a_trip_made_again_under_the_same_id_is_never_taken_for_the_old_one(self):
        """Both are version 1, so the number alone would let an old device overwrite the new trip."""
        self.put(trip())
        self.remove("t1", 1)
        self.is_(self.put(trip(save="s7", name="Made again")), 200)
        self.assertEqual(self.fake.trips[0]["version"], 1)
        self.is_(self.put(trip(save="s2", name="From an old phone"), 1), 409, "conflict")
        self.is_(self.remove("t1", 1), 409, "conflict")
        self.assertEqual(self.all()["trips"][0]["name"], "Made again")

    def test_trips_saved_without_an_id_can_still_be_changed(self):
        body = trip()
        del body["saveId"]
        self.put(body)
        self.assertEqual(self.is_(self.put(trip(save="s2"), "1/"), 200)["version"], 2)
        self.is_(self.put(trip(save="s3"), "2/"), 409, "conflict")

    def test_deleting_a_trip_changed_elsewhere_keeps_it(self):
        self.put(trip())
        self.put(trip(save="s2", name="Newer"), 1)
        answer = self.is_(self.remove("t1", 1), 409, "conflict")
        self.assertEqual((answer["trip"]["name"], answer["version"]), ("Newer", 2))
        self.assertEqual(len(self.fake.trips), 1)

    def test_200_trips(self):
        for i in range(200):
            self.fake.trips.append({"user_id": self.asha["id"], "client_id": f"x{i}", "version": 1, "data": trip(f"x{i}"), "updated_at": i})
        self.is_(self.put(trip("one-more")), 422, "trip_limit")
        self.assertEqual(self.is_(self.put(trip("x5", save="s2"), 1), 200)["version"], 2)     # changing one still works
        self.assertEqual(self.is_(self.put(trip("x7")), 200)["version"], 1)                   # a repeated "new" for number 200 too
        self.is_(self.remove("x9", 1), 200)
        self.is_(self.put(trip("one-more")), 200)
        self.assertEqual(len(self.all()["trips"]), 200)

    def test_bad_trips(self):
        for change in ({"id": "other"}, {"note": "nul \x00 here"}, {"note": "\ud800"}):
            self.is_(self.put(trip(**change), id="t1"), 422, "bad_trip")
        self.is_(self.client.put("/api/my/trips/t1", data='{"id":"t1","budget":NaN}', headers={**tb.ORIGIN, "X-Trip-Version": "new"},
                                 content_type="application/json"), 422, "bad_trip")
        self.is_(self.put(trip("bad id!"), id="bad%20id!"), 422, "bad_trip")
        self.is_(self.put(trip(note="x" * 400_000)), 413, "too_big")
        self.assertEqual(self.fake.trips, [])

    def test_odd_summaries_never_stop_a_save(self):
        odd = [{"name": ""}, {"name": "n" * 500}, {"name": None}, {"destination": "d" * 500, "country": 7}, {"startDate": "soon", "endDate": "2027-02-30"},
               {"startDate": "2027-03-09"}, {"travellers": 0}, {"travellers": 2.5}, {"travellers": True}, {"budget": -1}, {"budget": 1e300}, {"budget": "9"},
               {"currency": "eur"}, {"currency": None}]
        for i, change in enumerate(odd):
            body = trip(f"odd{i}", **change)
            self.is_(self.put(body), 200)
            self.assertIn(body, self.all()["trips"], "the plan itself must be kept exactly")

    def test_service_problems(self):
        self.put(trip())
        for forced, status in (((500, {}), 503), ((404, {"code": "PGRST205"}), 503), ((403, {"code": "42501"}), 503), ((401, {}), 401), ((200, {"x": 1}), 503)):
            self.fake.force["rest/trips"] = forced
            self.assertEqual(self.client.get("/api/my/trips").status_code, status)
            self.assertEqual(self.put(trip(save="s2"), 1).status_code, status)
            self.assertEqual(self.remove("t1", 1).status_code, status)


class Isolation(TripsBase):
    def setUp(self):
        super().setUp()
        self.bela = self.fake.add_user("bela@example.test", name="Bela")
        self.other = self.new_browser()
        self.login("bela@example.test", self.other)

    def test_same_trip_id_two_people(self):
        self.is_(self.put(trip(name="Asha's")), 200)
        self.is_(self.put(trip(name="Bela's"), client=self.other), 200)
        self.is_(self.put(trip(save="s2", name="Bela's 2"), 1, self.other), 200)
        self.assertEqual([t["name"] for t in self.all()["trips"]], ["Asha's"])
        self.assertEqual([t["name"] for t in self.all(self.other)["trips"]], ["Bela's 2"])
        self.is_(self.remove("t1", 2, self.other), 200)
        self.assertEqual(self.all()["versions"], {"t1": 1})

    def test_no_reach_into_the_other_account(self):
        self.put(trip("secret", name="Asha's secret"))
        self.assertEqual(self.all(self.other), {"trips": [], "versions": {}})
        for r in (self.put(trip("secret", save="s2"), 1, self.other), self.remove("secret", 1, self.other)):
            self.assertNotIn("Asha", r.get_data(as_text=True))
        self.is_(self.put(trip("secret", save="s3", user_id=self.asha["id"], person_id=self.asha["id"]), client=self.other), 200)
        self.assertEqual(sorted(t["user_id"] for t in self.fake.trips), sorted([self.asha["id"], self.bela["id"]]))
        self.assertEqual(self.all()["trips"][0]["name"], "Asha's secret")

    def test_every_database_request_names_the_owner(self):
        self.fake.rest_calls.clear()
        self.put(trip(), client=self.other)
        self.put(trip(save="s2"), 1, self.other)
        self.put(trip(save="s3"), 1, self.other)
        self.remove("t1", 1, self.other)
        self.all(self.other)
        for method, table, query, _ in self.fake.rest_calls:
            if method != "POST":
                self.assertEqual(query.get("user_id" if table == "trips" else "id"), "eq." + self.bela["id"], (method, table))

    def test_signed_out(self):
        self.put(trip())
        stranger = self.new_browser()
        self.assertEqual(stranger.get("/api/my/trips").status_code, 401)
        self.assertEqual(self.put(trip(), client=stranger).status_code, 401)
        self.assertEqual(self.remove("t1", 1, stranger).status_code, 401)

    def test_deleting_an_account_removes_only_its_trips(self):
        self.put(trip())
        self.put(trip(), client=self.other)
        self.assertEqual(self.post("/api/me/delete", {"password": ta.PASSWORD}).status_code, 200)
        self.assertEqual([t["user_id"] for t in self.fake.trips], [self.bela["id"]])


class ConfirmEmail(ta.AuthBase):
    LINK = "abcdef0123456789abcdef"

    def setUp(self):
        super().setUp()
        self.user = self.fake.add_user("new@example.test", confirmed=False)
        self.fake.links[(self.LINK, "email")] = self.user["id"]

    def press(self, token=LINK, kind="email", client=None, headers=tb.ORIGIN):
        return (client or self.client).post("/auth/confirm", data={"token_hash": token, "type": kind}, headers=headers)

    def open(self, query):
        return self.client.get("/auth/confirm?" + query)

    def test_opening_the_link_changes_nothing(self):
        for method in ("get", "head", "get"):
            r = getattr(self.client, method)(f"/auth/confirm?token_hash={self.LINK}&type=email")
            self.assertEqual(r.status_code, 200)
            self.assertIsNone(r.headers.get("Set-Cookie"))
        self.assertIn("Confirm my email</button>", r.get_data(as_text=True))
        self.assertEqual(self.fake.calls, [])
        self.assertIsNone(self.user["email_confirmed_at"])

    def test_the_button_confirms_but_does_not_sign_in(self):
        r = self.press()
        self.assertEqual(r.status_code, 200)
        self.assertIn("Your email is confirmed", r.get_data(as_text=True))
        self.assertIsNone(r.headers.get("Set-Cookie"))
        self.assertIsNone(self.me())
        self.assertEqual(self.fake.sessions, {}, "the unused session must be ended")
        self.assertEqual(self.login("new@example.test").status_code, 200)

    def test_it_works_once(self):
        self.press()
        r = self.press()
        self.assertEqual(r.status_code, 400)
        self.assertIn("doesn't work any more", r.get_data(as_text=True))

    def test_bad_links(self):
        bad = [("", "email"), ("short", "email"), (self.LINK, "recovery"), (self.LINK, "magiclink"), (self.LINK, ""), ('"><script>alert(1)</script>', "email"),
               (self.LINK + "\n", "email")]
        for token, kind in bad:
            self.fake.rate.clear()
            self.assertEqual(self.press(token, kind).status_code, 400, (token, kind))
            page = self.client.get("/auth/confirm", query_string={"token_hash": token, "type": kind})
            self.assertEqual(page.status_code, 400)
            self.assertNotIn("<script", page.get_data(as_text=True))
        self.assertEqual(self.fake.calls, [])
        self.assertEqual(self.press("f" * 20).status_code, 400)
        self.assertIsNone(self.user["email_confirmed_at"])

    def test_other_websites_cannot_press_it(self):
        for headers in ({}, {"Origin": "https://evil.example"}, {"Origin": "null"}):
            self.assertEqual(self.press(headers=headers).status_code, 403)
        self.assertEqual(self.fake.calls, [])

    def test_someone_already_signed_in_stays_themself(self):
        asha = self.fake.add_user("asha@example.test")
        self.login()
        self.press()
        self.assertEqual(self.me()["id"], asha["id"])

    def test_guessing_is_limited(self):
        codes = [self.press("f" * 20).status_code for _ in range(11)]
        self.assertEqual(codes, [400] * 10 + [429])

    def test_outage_keeps_the_link_usable(self):
        self.fake.force["verify"] = (500, {})
        self.assertEqual(self.press().status_code, 503)
        self.fake.force.clear()
        self.assertEqual(self.press().status_code, 200)

    def test_page_headers(self):
        r = self.open(f"token_hash={self.LINK}&type=email")
        self.assertEqual((r.headers["Cache-Control"], r.headers["X-Frame-Options"], r.headers["Referrer-Policy"]), ("no-store", "DENY", "same-origin"))
        self.assertIn("default-src 'none'", r.headers["Content-Security-Policy"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
