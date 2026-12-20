'use strict';
// Talks to Instagram (Graph API). Logs only the HTTP status and Meta's error code, never message text, names or the token.

function createGraph({ host, version, token, fetchImpl = fetch }) {
  const base = `https://${host}/${version}`;

  async function call(method, path, { query, body } = {}) {
    const url = new URL(`${base}/${path}`);
    for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, v);
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10000),
      });
    } catch (err) {
      console.error(`Instagram call failed: ${method} ${path.split('/').pop()} (${err.name})`);
      return { ok: false, data: null };
    }
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) {
      const e = (data && data.error) || {};
      console.error(`Instagram call failed: HTTP ${res.status} code ${e.code || '?'} sub ${e.error_subcode || '-'}`);
    }
    return { ok: res.ok, data };
  }

  const seg = encodeURIComponent;
  return {
    async getCaption(mediaId) {
      const r = await call('GET', seg(mediaId), { query: { fields: 'caption' } });
      return r.ok && r.data && typeof r.data.caption === 'string' ? r.data.caption : '';
    },
    // { name: first name or '', follows: true | false | null (null = Instagram did not say) }
    async getProfile(userId) {
      const r = await call('GET', seg(userId), { query: { fields: 'name,is_user_follow_business' } });
      if (!r.ok || !r.data) return { name: '', follows: null };
      const follows = typeof r.data.is_user_follow_business === 'boolean' ? r.data.is_user_follow_business : null;
      const first = typeof r.data.name === 'string' ? r.data.name.trim().split(/\s+/)[0] : '';
      return { name: first, follows };
    },
    async sendMessage(businessId, userId, message) {
      return (await call('POST', `${seg(businessId)}/messages`, { body: { recipient: { id: userId }, message } })).ok;
    },
    // The first DM to someone who only commented: addressed to the comment, not to the person.
    async privateReply(businessId, commentId, message) {
      return (await call('POST', `${seg(businessId)}/messages`, { body: { recipient: { comment_id: commentId }, message } })).ok;
    },
    async replyToComment(commentId, text) {
      return (await call('POST', `${seg(commentId)}/replies`, { body: { message: text } })).ok;
    },
  };
}

module.exports = { createGraph };
