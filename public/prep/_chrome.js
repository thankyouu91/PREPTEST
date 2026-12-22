/* ============================================================
   Test Prep - the exam screens' header bar and toast.
   Call PrepChrome.mount({ title }) on a page with #app > #main.
   ============================================================ */

const PrepChrome = {
  tenantName() {
    const t = PREP.tenants.find(x => x.id === PrepTheme.tenant());
    return t ? t.name : PREP.tenants[0].name;
  },

  mount(opts) {
    opts = opts || {};
    const app = PREP.qs('#app');
    const main = PREP.qs('#main');
    if (!app || !main) return;
    main.insertAdjacentHTML('afterbegin',
      '<header class="sticky top-0 z-30 border-b border-line bg-card">' +
        '<div class="flex items-center gap-3 h-16 px-4 sm:px-6 lg:px-10">' +
          '<b data-brand-name class="font-extrabold tracking-tight text-[16px] shrink-0">' + PREP.esc(this.tenantName()) + '</b>' +
          '<span class="text-line">|</span>' +
          '<h1 class="text-[15px] font-semibold text-muted truncate">' + PREP.esc(opts.title || '') + '</h1>' +
        '</div>' +
      '</header>');
    main.classList.add('min-h-[100dvh]', 'pb-12');
  },

  toast(msg, type) {
    let holder = PREP.qs('#toast-holder');
    if (!holder) {
      holder = document.createElement('div');
      holder.id = 'toast-holder';
      holder.className = 'fixed bottom-24 lg:bottom-8 inset-x-0 z-[70] flex flex-col items-center gap-2 px-4 pointer-events-none';
      document.body.appendChild(holder);
    }
    const t = document.createElement('div');
    t.className = 'card px-4 py-2.5 text-sm font-semibold shadow-soft-lg flex items-center gap-2 rise';
    t.innerHTML = (type === 'error'
      ? '<span class="text-danger">' + PREP.icon('alert', 'w-5 h-5') + '</span>'
      : '<span class="text-accent-strong">' + PREP.icon('check', 'w-5 h-5') + '</span>') + PREP.esc(msg);
    holder.appendChild(t);
    setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .4s'; }, 2400);
    setTimeout(() => t.remove(), 2900);
  }
};
