// Meta Pixel behind the same consent banner as Google Analytics (js/consent.js).
// fbevents.js is not downloaded until the visitor clicks "Akceptuję"; the choice is shared with GA
// (localStorage "consent-analytics"). Rejecting later revokes consent and deletes the _fbp/_fbc cookies.
// A sent contact form is reported as the standard "Lead" event (no form content is sent).
(() => {
  const banner = document.getElementById('consent');
  const id = banner && banner.dataset.meta;
  if (!banner || !id) return;

  const KEY = 'consent-analytics';
  const get = () => { try { return localStorage.getItem(KEY); } catch { return null; } };

  let loaded = false;
  function load() {
    if (loaded) return;
    loaded = true;
    const fbq = window.fbq = function () {
      fbq.callMethod ? fbq.callMethod.apply(fbq, arguments) : fbq.queue.push(arguments);
    };
    if (!window._fbq) window._fbq = fbq;
    fbq.push = fbq; fbq.loaded = true; fbq.version = '2.0'; fbq.queue = [];
    const s = document.createElement('script');
    s.async = true;
    s.src = 'https://connect.facebook.net/en_US/fbevents.js';
    document.head.append(s);
    fbq('init', id);
    fbq('track', 'PageView');
  }
  function forget() {
    const host = location.hostname;
    const domains = ['', host, '.' + host, '.' + host.split('.').slice(-2).join('.')];
    for (const c of document.cookie.split(';')) {
      const name = c.split('=')[0].trim();
      if (!/^_fb[pc]$/.test(name)) continue;
      for (const d of domains) document.cookie = `${name}=; Max-Age=0; path=/${d ? '; domain=' + d : ''}`;
    }
  }

  const choice = get();
  if (choice === 'granted') load();
  else if (choice === 'denied') forget();

  banner.addEventListener('click', (e) => {
    const button = e.target.closest('[data-consent]');
    if (!button) return;
    if (button.dataset.consent === 'granted') return load();
    if (loaded && window.fbq) window.fbq('consent', 'revoke');
    forget(); // js/consent.js reloads the page if trackers were already running
  });

  // Lead: js/main.js writes the form's success message into #form-status after a sent enquiry.
  const form = document.getElementById('lead-form');
  const status = document.getElementById('form-status');
  if (!form || !status) return;
  new MutationObserver(() => {
    try {
      if (loaded && window.fbq && status.textContent === form.dataset.msgSuccess) window.fbq('track', 'Lead');
    } catch { /* tracking must never break the page */ }
  }).observe(status, { childList: true, characterData: true, subtree: true });
})();
