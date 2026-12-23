/* Shared by the candidate's pages: the landing page, the exam and the report. */
const PREP = {
  t(en, vi) { return window.PREP_I18N && window.PREP_I18N.lang === 'vi' ? vi : en; },
  esc(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },
  qs(sel, root) { return (root || document).querySelector(sel); },
  qsa(sel, root) { return Array.from((root || document).querySelectorAll(sel)); },

  /* Inline SVG icons (Lucide, stroke 1.9, currentColor) */
  icon(name, cls) {
    const paths = {
      alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
      check: '<path d="M20 6 9 17l-5-5"/>',
      mic: '<rect width="6" height="12" x="9" y="2" rx="3"/><path d="M19 10v1a7 7 0 0 1-14 0v-1"/><path d="M12 18v4"/>',
      play: '<path d="m6.5 4 13 8-13 8Z"/>'
    };
    return '<svg class="' + (cls || 'w-5 h-5') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (paths[name] || '') + '</svg>';
  }
};

/* Calls the API with the CSRF token from the prep_csrf cookie. Always resolves
   { ok, status, data }: a network failure never throws. */
const PrepApi = {
  csrf() {
    const m = document.cookie.match(/(?:^|;\s*)prep_csrf=([^;]*)/);
    return m ? decodeURIComponent(m[1]) : '';
  },

  req(method, path, body) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') {
      const t = this.csrf();
      if (t) headers['X-CSRF-Token'] = t;
    }
    return fetch(path, {
      method, headers, credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body)
    })
      .then(r => r.json().catch(() => ({})).then(data => ({ ok: r.ok, status: r.status, data })))
      .catch(() => ({ ok: false, status: 0, data: { error: 'Could not reach the server. Check your connection and try again.' } }));
  },

  get(p) { return this.req('GET', p); },
  post(p, b) { return this.req('POST', p, b === undefined ? {} : b); },
  patch(p, b) { return this.req('PATCH', p, b); },

  /* The error message to show, with a fallback for when the server said nothing */
  err(res, fallback) {
    return (res && res.data && res.data.error) || fallback || 'Something went wrong. Please try again.';
  }
};

/* ---------------- Service worker ----------------
   Registered from here rather than from _chrome.js because this file is the
   one script every student page loads, including the public landing page.
   _chrome.js only ships on pages behind the auth guard, and an app that can
   only be installed after signing in is not installable in any useful sense.

   Failure is swallowed on purpose: the worker adds installability and an
   offline screen, so a browser that refuses it must still get a working app.
   Admin screens load neither file and stay online-only. */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {});
  });
}
