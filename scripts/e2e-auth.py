#!/usr/bin/env python3
"""Drives the whole auth lifecycle against a running stack (see scripts/e2e-auth.sh)."""
import hashlib, hmac, http.client, json, subprocess, sys, urllib.parse

API = ('127.0.0.1', int(sys.argv[1]))
MOCK = ('127.0.0.1', int(sys.argv[2]))
WEB = 'http://localhost:3000'
SETUP_CODE = sys.argv[3]
failed = 0

def check(ok, label, extra=''):
    global failed
    print(('  ok   ' if ok else '  FAIL ') + label + ((' :: ' + str(extra)) if (extra and not ok) else ''))
    failed += 0 if ok else 1

def call(method, path, cookie=None, bearer=None, origin=None, body=None, host=API, raw=None):
    conn = http.client.HTTPConnection(*host, timeout=15)
    headers = {}
    if cookie: headers['cookie'] = cookie
    if bearer: headers['authorization'] = 'Bearer ' + bearer
    if origin: headers['origin'] = origin
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    if data is not None: headers['content-type'] = 'application/json'
    conn.request(method, path, body=data, headers=headers)
    r = conn.getresponse()
    payload = r.read().decode()
    set_cookies = r.msg.get_all('set-cookie') or []
    try: parsed = json.loads(payload)
    except Exception: parsed = payload
    return r.status, dict((k.lower(), v) for k, v in r.getheaders()), parsed, set_cookies

def cookie_from(set_cookies, name):
    for c in set_cookies:
        if c.startswith(name + '='):
            value = c.split(';', 1)[0]
            return None if value == name + '=' else value
    return None

def flags(set_cookies, name):
    for c in set_cookies:
        if c.startswith(name + '='): return c.lower()
    return ''

def rpc(path, cookie=None, bearer=None, body=None, method='POST', origin=WEB):
    return call(method, path, cookie=cookie, bearer=bearer, origin=origin if method != 'GET' else None, body=body if body is not None else {})

# ---------------------------------------------------------------- first run
print('== first run (no GitHub App yet)')
s, _, st, _ = call('GET', '/auth/status')
check(s == 200 and st['needsSetup'] is True and st['authenticated'] is False, 'status says setup is needed', st)
check(call('GET', '/agent-jobs/list')[0] == 401, 'API is closed without credentials (401)')
check(call('POST', '/auth/setup', origin=WEB, body={'code': 'wrong'})[0] == 403, 'wrong setup code is refused')
check(call('POST', '/auth/setup', origin='http://evil.example', body={'code': SETUP_CODE})[0] == 400, 'setup from a foreign origin is refused')
s, _, _, sc = call('POST', '/auth/setup', origin=WEB, body={'code': SETUP_CODE})
setup_cookie = cookie_from(sc, 'ap_session')
check(s in (200, 201) and setup_cookie is not None, 'correct setup code starts a setup session')
f = flags(sc, 'ap_session')
check('httponly' in f and 'samesite=lax' in f, 'session cookie is HttpOnly + SameSite=Lax', f)

print('== the setup session can only create the GitHub App')
check(call('GET', '/agent-jobs/list', cookie=setup_cookie)[0] == 403, 'setup session cannot read jobs')
check(rpc('/agent-jobs/create', cookie=setup_cookie, body={'repositoryFullName': 'a/b', 'issueNumber': 1})[0] == 403, 'setup session cannot create jobs')
check(call('GET', '/auth/users', cookie=setup_cookie)[0] == 403, 'setup session cannot manage users')
check(call('GET', '/code-host/status', cookie=setup_cookie)[0] == 200, 'setup session can see GitHub App status')
check(rpc('/code-host/registration/start', cookie=setup_cookie, origin=None, body={'botName': 'Atlas-e2e'})[0] == 403, 'state-changing call without an allowed Origin is refused (CSRF)')
check(rpc('/code-host/registration/start', cookie=setup_cookie, body={'botName': 'no way'})[0] == 400, 'an invalid bot name is refused')
check(rpc('/code-host/registration/start', cookie=setup_cookie, body={'botName': 'GitHub'})[0] == 400, 'a reserved bot name is refused')
check(rpc('/code-host/registration/start', cookie=setup_cookie, body={'botName': 'taken-name'})[0] == 409, 'a bot name already taken on GitHub is refused (409)')
check(call('GET', '/code-host/bot/check-name?name=atlas-e2e', cookie=setup_cookie)[2].get('available') is True, 'name check reports a free name as available')
s, _, reg, _ = rpc('/code-host/registration/start', cookie=setup_cookie, body={'botName': 'Atlas-e2e'})
check(reg.get('kind') == 'form-post', 'registration is a browser form post', reg)
manifest = {'manifest': json.loads(reg['fields']['manifest']), 'action': reg['action'], 'state': reg['state']}
check(manifest['manifest']['name'] == 'Atlas-e2e', 'the App is named exactly what the operator chose', manifest['manifest'].get('name'))
check(s == 200 and manifest['manifest']['callback_urls'] == [f"http://localhost:{API[1]}/auth/github/callback", f"http://localhost:{API[1]}/plugins/github/speaker/callback"], 'manifest registers the OAuth callback URL', manifest)
check(manifest['manifest']['redirect_url'].endswith('/plugins/github/manifest/callback'), 'manifest redirect targets the API')
state = manifest['state']
action = urllib.parse.urlparse(manifest['action'])
check(urllib.parse.parse_qs(action.query).get('state') == [state], 'the action URL carries the state (GitHub only echoes state it was given)', manifest['action'])
check(not {'installation', 'installation_repositories'} & set(manifest['manifest']['default_events']), 'manifest does not list always-delivered events (github.com rejects them)')

def github_manifest_redirect(action_path_query, manifest_obj, cookie):
    """The browser POSTs the manifest to GitHub and follows its redirect back to the platform."""
    form = urllib.parse.urlencode({'manifest': json.dumps(manifest_obj)}).encode()
    conn = http.client.HTTPConnection(*MOCK)
    conn.request('POST', action_path_query, body=form, headers={'content-type': 'application/x-www-form-urlencoded'})
    r = conn.getresponse(); r.read()
    back = urllib.parse.urlparse(r.getheader('location'))
    return call('GET', f'{back.path}?{back.query}', cookie=cookie), back

print('== GitHub redirects back with the manifest code')
check(call('GET', f'/plugins/github/manifest/callback?code=abc&state={state}')[0] == 403, 'callback without a session is refused')
check(call('GET', '/plugins/github/manifest/callback?code=abc&state=forged', cookie=setup_cookie)[0] == 400, 'forged state is refused (400) and creates no app')
check(call('GET', '/plugins/github/manifest/callback?code=abc', cookie=setup_cookie)[0] == 400, 'a redirect without state is refused')
s2, _, st2, _ = call('GET', '/auth/status')
check(st2['needsSetup'] is True, 'refused callbacks left the platform in setup mode')
(s, h, _, _), back = github_manifest_redirect(action.path + ('?' + action.query if action.query else ''), manifest['manifest'], setup_cookie)
check('state=' in back.query, 'GitHub (mock) redirected back WITH the state', back.query)
check(s == 302 and 'github=connected' in h.get('location', ''), 'the real redirect connects the App', h.get('location'))
mlog = call('GET', '/_log', host=MOCK)[2]
posts = [e for e in mlog if e['type'] == 'manifest-post']
check(posts and posts[-1]['hadState'] is True, 'the browser form was posted with ?state=')
check(call('GET', '/auth/status')[2]['needsSetup'] is False, 'platform leaves setup mode')
check(call('GET', '/code-host/status', cookie=setup_cookie)[0] == 401, 'setup session is dead once the App exists')
check(call('POST', '/auth/setup', origin=WEB, body={'code': SETUP_CODE})[0] == 403, 'setup code stops working')

print('== sign in with GitHub')
def sign_in(login, tamper=False):
    s, h, _, sc = call('GET', '/auth/login?returnTo=%2Fjobs%2Fabc')
    assert s == 302, (s, h)
    loc = urllib.parse.urlparse(h['location'])
    q = urllib.parse.parse_qs(loc.query)
    state_cookie = cookie_from(sc, 'ap_oauth_state'); ret_cookie = cookie_from(sc, 'ap_oauth_return')
    cookies = f'{state_cookie}; {ret_cookie}'
    # "the browser" follows the redirect to GitHub, which bounces back with a code
    _, bh, _, _ = call('GET', f"/login/oauth/authorize?client_id={q['client_id'][0]}&redirect_uri={urllib.parse.quote(q['redirect_uri'][0])}&state={q['state'][0]}&as={login}", host=MOCK)
    back = urllib.parse.urlparse(bh['location'])
    bq = urllib.parse.parse_qs(back.query)
    cb_state = 'tampered' if tamper else bq['state'][0]
    s, h, _, sc = call('GET', f"{back.path}?code={bq['code'][0]}&state={cb_state}", cookie=cookies)
    return s, h.get('location', ''), cookie_from(sc, 'ap_session'), q

s, loc, owner_cookie, q = sign_in('owner')
check(q['redirect_uri'][0] == f"http://localhost:{API[1]}/auth/callback" and q['client_id'][0] == 'Iv1.mockclient', 'authorize URL uses the App client id and stable callback', q)
check(s == 302 and loc == f'{WEB}/jobs/abc' and owner_cookie, 'App owner signs in and lands on the requested page', loc)
log = call('GET', '/_log', host=MOCK)[2]
ex = [e for e in log if e['type'] == 'token-exchange']
check(ex and ex[-1]['secret_ok'] and ex[-1]['redirect_uri'] == q['redirect_uri'][0], 'platform sent the decrypted client secret + matching redirect_uri to GitHub')
s, _, st, _ = call('GET', '/auth/status', cookie=owner_cookie)
check(st['authenticated'] and {k: st['user'][k] for k in ('login', 'role', 'kind')} == {'login': 'owner', 'role': 'admin', 'kind': 'user'}, 'owner is an administrator', st)
check(st.get('loginProvider') == 'GitHub', 'the status says which platform signs people in', st)
check(call('GET', '/agent-jobs/list', cookie=owner_cookie)[0] == 200, 'admin can read jobs')

s, loc, no_cookie, _ = sign_in('mallory')
check(s == 302 and 'auth=denied' in loc and 'not-allowed' in loc and no_cookie is None, 'stranger is denied and gets no session', loc)
s, loc, no_cookie, _ = sign_in('owner', tamper=True)
check(s == 302 and 'auth=error' in loc and no_cookie is None, 'tampered OAuth state is rejected (login CSRF)', loc)

print('== roles and access requests (nobody types a login)')
s, loc, no_cookie, _ = sign_in('viewer1')
check(s == 302 and 'not-allowed' in loc and no_cookie is None, 'an unknown person is refused')
reqs = call('GET', '/auth/requests', cookie=owner_cookie)[2]['requests']
mine = [r for r in reqs if r['login'] == 'viewer1']
check(len(mine) == 1 and mine[0]['githubId'] == 101 and mine[0]['attempts'] == 1, 'the refusal became an access request with GitHub-verified identity', reqs)
check('mallory' in [r['login'] for r in reqs], 'the earlier stranger is waiting too')
check(call('GET', '/auth/requests', cookie=None)[0] == 401, 'requests are private')
s, _, body, _ = rpc('/auth/requests/approve', cookie=owner_cookie, body={'id': mine[0]['id'], 'role': 'viewer'})
check(s == 200 and body['user']['githubId'] == 101 and body['user']['role'] == 'viewer', 'admin approves with a role', body)
check('viewer1' not in [r['login'] for r in call('GET', '/auth/requests', cookie=owner_cookie)[2]['requests']], 'the request is cleared once approved')
s, loc, viewer_cookie, _ = sign_in('viewer1')
check(s == 302 and viewer_cookie, 'the approved person can sign in')
check(call('GET', '/agent-jobs/list', cookie=viewer_cookie)[0] == 200, 'viewer can read')
check(rpc('/agent-jobs/create', cookie=viewer_cookie, body={'repositoryFullName': 'a/b', 'issueNumber': 1})[0] == 403, 'viewer cannot create jobs')
check(call('GET', '/auth/users', cookie=viewer_cookie)[0] == 403, 'viewer cannot list users')
check(call('GET', '/auth/tokens', cookie=viewer_cookie)[0] == 403, 'viewer cannot list tokens')
check(call('POST', '/auth/logout', cookie=viewer_cookie, origin=WEB)[0] in (200, 201), 'viewer can sign out')
check(call('GET', '/agent-jobs/list', cookie=viewer_cookie)[0] == 401, 'signed-out session is dead server-side')
s, loc, viewer_cookie, _ = sign_in('viewer1')


print('== the bot: identity, pickers, machine user, labels')
s, _, info = call('GET', '/code-host/status', cookie=owner_cookie)[0:3]
bot = info['bot']
check(bot['name'] == 'Atlas-e2e' and bot['handle'] == '@atlas-e2e' and bot['triggerLabel'] == 'atlas-e2e' and bot['triageLabel'] == 'atlas-e2e-review', 'handle and labels are derived from the bot name', bot)
check(bot['assignee'] is None, 'no machine user linked yet')
s, _, synced, _ = rpc('/code-host/refresh', cookie=owner_cookie)
check(s == 200 and synced == {'installations': 1, 'repositories': 3}, 'sync reads installations and repositories through the (mock) GitHub API', synced)
people = [p['login'] for p in call('GET', '/code-host/people', cookie=owner_cookie)[2]['people']]
check('alice' in people and 'atlas-helper' in people and 'some-org' not in people and 'mallory' not in people, 'people picker lists real collaborators only', people)
check(call('GET', '/code-host/people', cookie=viewer_cookie)[0] == 200, 'viewers may read the pickers')
check(rpc('/code-host/bot/assignee', cookie=viewer_cookie, body={'personId': 200})[0] == 403, 'a viewer cannot link the machine user')
check(rpc('/code-host/bot/assignee', cookie=owner_cookie, body={'personId': 300})[0] == 400, 'an organization cannot be the machine user')
check(rpc('/code-host/bot/assignee', cookie=owner_cookie, body={'personId': 999})[0] == 400, 'an unknown GitHub id is refused')
s, _, linked, _ = rpc('/code-host/bot/assignee', cookie=owner_cookie, body={'personId': 200})
check(s == 200 and linked['bot']['assignee'] == {'login': 'atlas-helper', 'id': 200}, 'the machine user is linked after GitHub confirms it', linked)

check(rpc('/agent-jobs/repositories/upsert', cookie=owner_cookie, body={'repositoryFullName': 'evil/other', 'enabled': True})[0] == 400, 'a repository the bot cannot reach cannot be configured')
s, _, _, _ = rpc('/agent-jobs/repositories/upsert', cookie=owner_cookie, body={'repositoryFullName': 'owner/web', 'enabled': True, 'baseBranch': 'main', 'roles': ['issue_solver', 'code_reviewer', 'issue_triage']})
check(s == 200, 'an accessible repository can be enabled')
labels = [e['key'] for e in call('GET', '/_log', host=MOCK)[2] if e['type'] == 'label']
check('owner/web:atlas-e2e' in labels and 'owner/web:atlas-e2e-review' in labels, 'enabling a repository creates the bot labels on GitHub', labels)
wi = call('GET', '/code-host/work-items?repositoryFullName=owner%2Fweb&kind=issue', cookie=owner_cookie)
check(wi[0] == 200, 'work items are readable', wi[:3])
items = wi[2].get('items', [])
check([i['number'] for i in items] == [12, 9], 'issue picker lists open issues and never pull requests', items)
prs = call('GET', '/code-host/work-items?repositoryFullName=owner%2Fweb&kind=pull_request', cookie=owner_cookie)[2]['items']
check([i['number'] for i in prs] == [21], 'PR picker lists open pull requests', prs)
check(call('GET', '/code-host/work-items?repositoryFullName=evil%2Fother&kind=issue', cookie=owner_cookie)[0] == 404, 'work items of an unreachable repository are refused')
s, _, created, _ = rpc('/agent-jobs/create', cookie=owner_cookie, body={'repositoryFullName': 'owner/web', 'issueNumber': 21, 'targetType': 'pull_request', 'idempotencyKey': 'pick-pr'})
check(s == 200 and created['job']['role'] == 'code_reviewer' and created['job']['targetType'] == 'pull_request', 'assigning a picked pull request creates a review job', created['job'].get('role'))

print('== access picker')
s, _, body, _ = rpc('/auth/users/add', cookie=owner_cookie, body={'githubId': 103, 'role': 'viewer'})
check(s == 200 and body['user']['login'] == 'alice' and body['user']['githubId'] == 103, 'a picked collaborator is added with their GitHub-verified identity', body)
check(rpc('/auth/users/add', cookie=owner_cookie, body={'githubId': 300, 'role': 'viewer'})[0] == 400, 'an organization cannot be added as a user')
check(rpc('/auth/users/add', cookie=owner_cookie, body={'githubId': 999, 'role': 'viewer'})[0] == 400, 'an unknown GitHub id cannot be added')
check(rpc('/auth/users/add', cookie=viewer_cookie, body={'githubId': 103, 'role': 'admin'})[0] == 403, 'a viewer cannot add users')

print('== webhook triggers use the bot (no typed handles)')
def bot_hook(event, payload, delivery):
    body = json.dumps(payload).encode()
    sig = 'sha256=' + hmac.new(b'mock-webhook-secret', body, hashlib.sha256).hexdigest()
    conn = http.client.HTTPConnection(*API)
    conn.request('POST', '/webhooks/github', body=body, headers={'x-github-event': event, 'x-github-delivery': delivery, 'x-hub-signature-256': sig, 'content-type': 'application/json'})
    r = conn.getresponse()
    return r.status, json.loads(r.read() or b'{}')
repo = {'full_name': 'owner/web'}
who = {'login': 'alice', 'type': 'User'}
def comment(body, n=40, pr=False):
    issue = {'number': n, 'title': f'T{n}'}
    if pr: issue['pull_request'] = {'url': 'x'}
    return {'action': 'created', 'repository': repo, 'issue': issue, 'comment': {'body': body, 'author_association': 'MEMBER'}, 'sender': who}
st, r = bot_hook('issue_comment', comment('hey @atlas-e2e please fix', 40), 'b1')
check(r.get('status') == 'created' and r.get('role') == 'issue_solver', 'tagging @atlas-e2e in an issue starts the solver', r)
st, r = bot_hook('issue_comment', comment('@atlas-e2e review this', 41, pr=True), 'b2')
check(r.get('status') == 'created' and r.get('role') == 'code_reviewer', 'tagging it on a pull request starts a review', r)
st, r = bot_hook('issue_comment', comment('hey @my-agent', 42), 'b3')
check(r.get('status') == 'ignored', 'the old generic handle does nothing', r)
st, r = bot_hook('issues', {'action': 'labeled', 'repository': repo, 'issue': {'number': 43, 'title': 'x'}, 'label': {'name': 'atlas-e2e'}, 'sender': who}, 'b4')
check(r.get('status') == 'created' and r.get('role') == 'issue_solver', 'applying the bot label hands the issue over', r)
st, r = bot_hook('issues', {'action': 'labeled', 'repository': repo, 'issue': {'number': 44, 'title': 'x'}, 'label': {'name': 'atlas-e2e-review'}, 'sender': who}, 'b5')
check(r.get('status') == 'created' and r.get('role') == 'issue_triage', 'the review label asks for triage only', r)
st, r = bot_hook('issues', {'action': 'assigned', 'repository': repo, 'issue': {'number': 45, 'title': 'x'}, 'assignee': {'id': 200, 'login': 'atlas-helper'}, 'sender': who}, 'b6')
check(r.get('status') == 'created' and r.get('role') == 'issue_solver', 'assigning an issue to the machine user triggers the bot', r)
st, r = bot_hook('pull_request', {'action': 'assigned', 'repository': repo, 'pull_request': {'number': 46, 'title': 'p'}, 'assignee': {'id': 200, 'login': 'atlas-helper'}, 'sender': who}, 'b7')
check(r.get('status') == 'created' and r.get('role') == 'code_reviewer', 'assigning a pull request to it starts a review', r)
st, r = bot_hook('issues', {'action': 'assigned', 'repository': repo, 'issue': {'number': 47, 'title': 'x'}, 'assignee': {'id': 103, 'login': 'alice'}, 'sender': who}, 'b8')
check(r.get('status') == 'ignored', 'assigning to anyone else does nothing', r)
st, r = bot_hook('issues', {'action': 'assigned', 'repository': {'full_name': 'owner/docs'}, 'issue': {'number': 48, 'title': 'x'}, 'assignee': {'id': 200}, 'sender': who}, 'b9')
check(r.get('status') == 'ignored', 'a repository with no enabled policy ignores it all', r)

print('== CSRF + admin safety')
check(rpc('/agent-jobs/create', cookie=owner_cookie, origin='http://evil.example', body={'repositoryFullName': 'a/b', 'issueNumber': 1})[0] == 403, 'cookie + foreign Origin is refused')
check(rpc('/agent-jobs/create', cookie=owner_cookie, origin=None, body={'repositoryFullName': 'a/b', 'issueNumber': 1})[0] == 403, 'cookie without Origin is refused')
check(rpc('/agent-jobs/create', cookie=owner_cookie, body={'repositoryFullName': 'a/b', 'issueNumber': 1})[0] == 200, 'cookie + dashboard Origin is accepted')
users = call('GET', '/auth/users', cookie=owner_cookie)[2]['users']
owner_id = [u['id'] for u in users if u['login'] == 'owner'][0]
s, _, body, _ = rpc('/auth/users/disable', cookie=owner_cookie, body={'id': owner_id, 'disabled': True})
check(s == 400 and 'last active administrator' in json.dumps(body) or 'own account' in json.dumps(body), 'cannot disable yourself / the last admin (clear 400, not 500)', body)
check(rpc('/auth/users/remove', cookie=owner_cookie, body={'id': owner_id})[0] == 400, 'cannot remove the last administrator (400)')
check(call('GET', '/agent-jobs/list', cookie=owner_cookie)[0] == 200, 'owner is still signed in')

print('== API tokens')
s, _, tok, _ = rpc('/auth/tokens/create', cookie=owner_cookie, body={'name': 'ci', 'role': 'viewer', 'expiresInDays': 1})
token = tok['token']
check(s == 200 and token.startswith('apt_') and 'tokenHash' not in json.dumps(tok['record']), 'token created, plaintext shown once, no hash exposed')
check(call('GET', '/auth/tokens', cookie=owner_cookie)[2]['tokens'][0].get('prefix') == token[:8], 'list shows only a prefix')
check(call('GET', '/agent-jobs/list', bearer=token)[0] == 200, 'Bearer token can read')
check(rpc('/agent-jobs/create', bearer=token, origin=None, body={'repositoryFullName': 'a/b', 'issueNumber': 2})[0] == 403, 'viewer token cannot write')
check(call('GET', '/agent-jobs/list?token=' + token)[0] == 401, 'tokens in the URL are not accepted')
check(call('GET', '/agent-jobs/list', bearer=token + 'x')[0] == 401, 'altered token is refused')
check(call('GET', '/agent-jobs/list', cookie=owner_cookie, bearer='apt_wrong')[0] == 401, 'bad Bearer does not fall back to a valid cookie')
tid = call('GET', '/auth/tokens', cookie=owner_cookie)[2]['tokens'][0]['id']
check(rpc('/auth/tokens/revoke', cookie=owner_cookie, body={'id': tid})[0] == 200, 'token revoked')
check(call('GET', '/agent-jobs/list', bearer=token)[0] == 401, 'revoked token stops working immediately')

print('== audit actor comes from the principal, not a header')
s, _, created, _ = call('POST', '/agent-jobs/create', cookie=owner_cookie, origin=WEB, body={'repositoryFullName': 'a/b', 'issueNumber': 77, 'idempotencyKey': 'actor-1'})
actor = created['job'].get('triggerActor')
check(actor == 'owner', 'job actor is the signed-in user', actor)
# a spoofed header must be ignored
conn = http.client.HTTPConnection(*API); conn.request('POST', '/agent-jobs/create', body=json.dumps({'repositoryFullName': 'a/b', 'issueNumber': 78, 'idempotencyKey': 'actor-2'}), headers={'content-type': 'application/json', 'cookie': owner_cookie, 'origin': WEB, 'x-agent-actor': 'someone-else'})
spoof = json.loads(conn.getresponse().read())['job'].get('triggerActor')
check(spoof == 'owner', 'x-agent-actor header is ignored', spoof)

print('== SSE + webhook')
out = subprocess.run(['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '-m', '2', f'http://{API[0]}:{API[1]}/agent-events/stream'], capture_output=True, text=True).stdout
check(out == '401', 'SSE without a session is refused', out)
sse = subprocess.run(['curl', '-s', '-m', '2', '-D', '-', '-o', '/dev/null', '-H', f'cookie: {owner_cookie}', f'http://{API[0]}:{API[1]}/agent-events/stream'], capture_output=True, text=True).stdout
check(sse.startswith('HTTP/1.1 200'), 'SSE works with the session cookie')
payload = json.dumps({'action': 'created', 'repository': {'full_name': 'nobody/x'}, 'issue': {'number': 1}, 'comment': {'body': 'hi', 'author_association': 'NONE'}, 'sender': {'login': 'x', 'type': 'User'}}).encode()
def hook(secret, delivery):
    sig = 'sha256=' + hmac.new(secret.encode(), payload, hashlib.sha256).hexdigest()
    conn = http.client.HTTPConnection(*API); conn.request('POST', '/webhooks/github', body=payload, headers={'x-github-event': 'issue_comment', 'x-github-delivery': delivery, 'x-hub-signature-256': sig, 'content-type': 'application/json'})
    return conn.getresponse().status
check(hook('mock-webhook-secret', 'auth-e2e-1') == 202, 'webhook signed with the App secret from the manifest is accepted')
check(hook('wrong-secret', 'auth-e2e-2') == 401, 'webhook with a wrong secret is refused (401)')

print('== logout')
check(call('POST', '/auth/logout', cookie=owner_cookie, origin=WEB)[0] in (200, 201), 'owner signs out')
check(call('GET', '/agent-jobs/list', cookie=owner_cookie)[0] == 401, 'old session cookie no longer works')

print()
print('AUTH E2E: ALL CHECKS PASSED' if not failed else f'AUTH E2E: {failed} FAILURE(S)')
sys.exit(1 if failed else 0)
