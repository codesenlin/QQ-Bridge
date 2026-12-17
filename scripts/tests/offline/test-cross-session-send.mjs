// 跨会话发送授权：工作模式（reserved2）下，一个会话的 agentToken 只有在
// socialV2.tools.crossSessionSend=true 时才被允许向另一个已白名单会话发送；
// 读接口仍必须保持会话隔离。
import assert from 'node:assert/strict';
import http from 'node:http';
import { bridgeHarness } from '../../audit/audit-bridge-harness.mjs';

const A = 'group:456';
const B = 'group:789';

function request(port, pathname, { method = 'POST', body, token } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: pathname, method,
      headers: {
        'content-type': 'application/json',
        'x-console-token': 'fixture-console-token',
        'x-agent-call': '1',
        ...(token ? { 'x-agent-token': token } : {})
      }
    }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(text) }); }
        catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('request timeout')));
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function harness(crossSessionSend) {
  const h = await bridgeHarness({
    config: {
      allow: { groups: ['456', '789'], private: ['123'] },
      socialV2: { tools: { crossSessionSend } }
    }
  });
  h.setMode('reserved2');
  h.setReady(true);
  const tokenA = h.getSocialV2State(A).agentToken;
  h.getSocialV2State(B);
  const server = h.startConsoleServer();
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  return { h, server, port: server.address().port, tokenA };
}

// 关闭时：发到另一个已白名单群也必须被 token 隔离拦住。
{
  const { h, server, port, tokenA } = await harness(false);
  try {
    const r = await request(port, '/api/send/group', { token: tokenA, body: { groupId: '789', message: 'cross', token: tokenA } });
    assert.equal(r.status, 403, r.json?.error);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await h.close();
  }
  console.log('PASS crossSessionSend=false keeps token bound to its own conversation');
}

// 开启时：同 token 可发到另一个白名单群；读接口仍不能跨会话。
{
  const { h, server, port, tokenA } = await harness(true);
  try {
    const r = await request(port, '/api/send/group', { token: tokenA, body: { groupId: '789', message: 'cross', token: tokenA } });
    assert.equal(r.status, 200, r.json?.error);
    assert.equal(r.json.ok, true);

    const msg = await request(port, '/api/socialV2/send-message', {
      token: tokenA,
      body: { key: B, messages: ['cross via send-message'], token: tokenA }
    });
    assert.equal(msg.status, 200, msg.json?.error);

    const read = await request(port, `/api/socialV2/unread?key=${encodeURIComponent(B)}`, { method: 'GET', token: tokenA });
    assert.equal(read.status, 403, 'read endpoints must stay session-isolated even when cross-send is enabled');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await h.close();
  }
  console.log('PASS crossSessionSend=true allows send-only cross-conversation access');
}
