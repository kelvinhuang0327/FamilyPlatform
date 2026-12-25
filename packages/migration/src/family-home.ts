const escapeHtml = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

interface FamilyHomeCard {
  readonly href: string;
  readonly title: string;
  readonly description: string;
  readonly testId: string;
  /** Short label that marks the card to use first among similar ones. */
  readonly badge?: string;
}

const CARDS: readonly FamilyHomeCard[] = [
  {
    href: '/housekeeping',
    title: 'Housekeeping',
    description: 'Manage records, room settings, rates, and daily results.',
    testId: 'housekeeping-entry',
  },
  {
    href: '/kids-zone',
    title: 'Kids Zone',
    description: 'Play Story, Color Match, and Shape Match in the current session.',
    testId: 'kids-zone-entry',
  },
  {
    href: '/mission',
    title: 'Mission Flow',
    description: 'Follow the time-based checklist and adjust this session\'s missions.',
    testId: 'mission-entry',
  },
  {
    href: '/accounting',
    title: 'Accounting',
    description: 'View the authorized household ledger and migration audit.',
    testId: 'accounting-entry',
  },
  {
    href: '/gallery',
    title: 'Gallery',
    description: 'Browse canonical Gallery media and import a supported backup.',
    testId: 'gallery-entry',
  },
  {
    href: '/inventory-shopping',
    title: 'Inventory & Shopping',
    description: 'See stock, use up what expires soon, and restock from one shopping list.',
    testId: 'inventory-shopping-entry',
    badge: 'Main inventory page',
  },
  {
    href: '/inventory',
    title: 'Household Inventory',
    description: 'Track household supplies, low stock, and expiry dates. Keeps its own separate records.',
    testId: 'household-inventory-entry',
  },
  {
    href: '/shopping-list',
    title: 'Household Shopping List',
    description: 'Review the supplies your household needs to replenish. Keeps its own separate records.',
    testId: 'household-shopping-list-entry',
  },
];

const renderCard = ({ href, title, description, testId, badge }: FamilyHomeCard): string => `
      <a class="product-card" href="${escapeHtml(href)}" data-testid="${escapeHtml(testId)}">
        <span class="product-card-icon" aria-hidden="true">→</span>
        <span>
          ${badge === undefined ? '' : `<span class="product-card-badge" data-testid="${escapeHtml(testId)}-badge">${escapeHtml(badge)}</span>`}
          <strong>${escapeHtml(title)}</strong>
          <span class="product-card-description">${escapeHtml(description)}</span>
        </span>
      </a>`;

export const renderFamilyHomePage = (): string => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Family Platform Home</title>
    <style>
      :root { color-scheme: light; font-family: ui-rounded, "Avenir Next", system-ui, sans-serif; color: #243247; background: #f4f8fb; }
      * { box-sizing: border-box; }
      body { margin: 0; min-width: 320px; background: linear-gradient(150deg, #f4f8fb 0%, #eaf3f7 100%); }
      a { color: inherit; }
      .page { width: min(calc(100% - 2rem), 72rem); margin: 0 auto; padding: clamp(1.5rem, 5vw, 4rem) 0; }
      .hero { max-width: 44rem; margin-bottom: 2rem; }
      h1, h2, p { margin-top: 0; }
      h1 { margin-bottom: .6rem; font-size: clamp(2.2rem, 7vw, 4.5rem); letter-spacing: -.04em; }
      .eyebrow { margin-bottom: .75rem; color: #3e8dad; font-size: .8rem; font-weight: 900; letter-spacing: .12em; }
      .lede { margin-bottom: 0; color: #5e7285; font-size: clamp(1rem, 2vw, 1.2rem); line-height: 1.65; }
      .product-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 1rem; }
      .product-card { display: flex; align-items: flex-start; gap: 1rem; min-height: 12rem; padding: 1.35rem; border: 1px solid #d3e1e8; border-radius: 1.35rem; background: rgba(255, 255, 255, .92); box-shadow: 0 .75rem 1.8rem rgba(41, 76, 99, .09); text-decoration: none; transition: border-color .2s, transform .2s, box-shadow .2s; }
      .product-card:hover, .product-card:focus-visible { border-color: #4c9abd; box-shadow: 0 1rem 2rem rgba(41, 76, 99, .14); transform: translateY(-2px); }
      .product-card-icon { display: grid; flex: 0 0 2.6rem; place-items: center; width: 2.6rem; height: 2.6rem; border-radius: .9rem; color: #fff; background: #3e8dad; font-size: 1.4rem; font-weight: 900; }
      .product-card strong, .product-card-description { display: block; }
      .product-card strong { margin: .15rem 0 .55rem; font-size: 1.25rem; }
      .product-card-badge { display: inline-block; padding: .2rem .6rem; border-radius: 999px; color: #fff; background: #2b6f8d; font-size: .75rem; font-weight: 800; }
      .product-card-description { color: #60738a; line-height: 1.55; }
      @media (max-width: 760px) { .product-grid { grid-template-columns: 1fr; } .product-card { min-height: auto; } }
      @media (max-width: 480px) { .page { width: min(calc(100% - 1rem), 72rem); padding-top: 1.25rem; } .hero { margin-bottom: 1.25rem; } }
    </style>
  </head>
  <body>
    <main class="page" data-testid="family-home">
      <header class="hero">
        <p class="eyebrow">FAMILY PLATFORM</p>
        <h1>Family Platform</h1>
        <p class="lede">One home for the family tools and activities that are ready to use today.</p>
      </header>
      <nav class="product-grid" aria-label="Family Platform areas">
${CARDS.map(renderCard).join('')}
      </nav>
    </main>
  </body>
</html>`;
