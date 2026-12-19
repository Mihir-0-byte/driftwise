# tests/ui_server.py
# The whole site with a FAKE Supabase, for frontend/tests/ui.test.ts (which starts
# it by itself). Only for tests: it listens on this computer only, uses made-up
# accounts, and keeps everything in a temporary folder.
#
#   python tests/ui_server.py [legacy]      "legacy": the original accounts instead

import json
import pathlib
import sys
import tempfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import test_auth as ta  # noqa: E402
import test_backend as tb  # noqa: E402
from flask import jsonify, request  # noqa: E402
from werkzeug.serving import make_server  # noqa: E402

legacy = "legacy" in sys.argv
fake = ta.FakeAuth()
env = tb.LOCAL if legacy else {**tb.LOCAL, **ta.KEYS, "SUPABASE_URL": fake.url}
server = tb.load_backend(env, tempfile.mkdtemp(prefix="driftwise-ui-"))
server.auth.STEADY_SECONDS = 0
app = server.app


@app.post("/test/do")
def do():
    """Look at or change the fake service: the test sends Python, and gets `out` back."""
    scope = {"fake": fake, "server": server, "out": None}
    fake.rate.clear()
    sys.modules["limits"].reset_memory()
    exec(request.get_json()["code"], scope)  # noqa: S102 (a test tool, on this computer only)
    return jsonify(out=scope["out"])


web = make_server("127.0.0.1", 0, app, threaded=True)
print(json.dumps({"port": web.server_port}), flush=True)
web.serve_forever()
