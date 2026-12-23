"""실행기 중복 실행 방지와 끄기 시험.  python3 tests/test_instance.py"""
import json, os, subprocess, sys, tempfile, time, urllib.request
here = os.path.dirname(os.path.abspath(__file__))
srv = os.path.join(here, "..", "server", "warroom.py")
env = dict(os.environ, HOME=tempfile.mkdtemp(), PYTHONIOENCODING="utf-8")
env["USERPROFILE"] = env["HOME"]
args = [sys.executable, srv, "--no-browser", "--no-update-check", "--port", "18866"]
a = subprocess.Popen(args, env=env, stdout=subprocess.PIPE, text=True, encoding="utf-8")
url = ""
for _ in range(50):
    line = a.stdout.readline()
    if "http://" in line:
        url = line.split("열기: ")[1].strip(); break
assert url, "첫 실행기 주소"
sess = os.path.join(env["HOME"], ".jageum-jeonseon", "session.json")
for _ in range(20):
    if os.path.exists(sess): break
    time.sleep(.1)
assert os.path.exists(sess), "세션 파일"
b = subprocess.run(args, env=env, capture_output=True, text=True, encoding="utf-8", timeout=20)
assert "이미 실행 중" in b.stdout and url in b.stdout and b.returncode == 0, b.stdout + b.stderr
tok = url.split("t=")[1]
op = urllib.request.build_opener(urllib.request.ProxyHandler({}))
req = urllib.request.Request(url.split("/?")[0] + "/api/shutdown", data=b"{}", method="POST", headers={"X-Warroom-Token": tok, "Content-Type": "application/json"})
assert json.loads(op.open(req, timeout=5).read())["ok"]
a.wait(timeout=10)
assert a.returncode == 0 and not os.path.exists(sess), "끄면 세션 파일 정리"
# 끄자마자 다시 켜도 같은 주소 (열려 있던 탭이 이어지도록)
def start(path):
    p = subprocess.Popen([sys.executable, path] + args[2:], env=env, stdout=subprocess.PIPE, text=True, encoding="utf-8")
    out = ""
    for _ in range(50):
        line = p.stdout.readline(); out += line
        if "http://" in line: return p, line.split("열기: ")[1].strip(), out
    raise AssertionError(out)
def ping(url):
    r = urllib.request.Request(url.split("/?")[0] + "/api/ping", headers={"X-Warroom-Token": url.split("t=")[1]})
    return json.loads(op.open(r, timeout=5).read())["version"]
port = url.split("/?")[0]
# 이전 버전이 켜져 있으면 새 버전이 끄고 같은 주소를 넘겨받는다. 반대로는 바꾸지 않는다
src = open(srv, encoding="utf-8").read(); import re
cur = re.search(r'VERSION = "([^"]+)"', src).group(1)
old_dir = os.path.join(env["HOME"], "old", "server"); os.makedirs(old_dir)
old_srv = os.path.join(old_dir, "warroom.py")
open(old_srv, "w", encoding="utf-8").write(src.replace(f'VERSION = "{cur}"', 'VERSION = "0.0.1"'))
o, ourl, _ = start(old_srv)
assert ourl.split("/?")[0] == port and ping(ourl) == "0.0.1", ourl
for _ in range(20):
    if os.path.exists(sess): break
    time.sleep(.1)
n, nurl, out = start(srv)
o.wait(timeout=10)
assert "이전 버전" in out and nurl.split("/?")[0] == port and ping(nurl) == cur, (out, nurl)
time.sleep(.5)
assert json.load(open(sess))["token"] == nurl.split("t=")[1], "새 실행기의 세션 파일이 남아 있음"
r = subprocess.run([sys.executable, old_srv] + args[2:], env=env, capture_output=True, text=True, encoding="utf-8", timeout=20)
assert "이미 실행 중" in r.stdout and ping(nurl) == cur, r.stdout
n.terminate(); n.wait(timeout=10)
print("ok: 중복 실행 방지·끄기 / 다시 켜도 같은 주소 / 새 버전이 이전 버전을 대신함")
