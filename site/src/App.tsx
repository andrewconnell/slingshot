import type { SiteContent } from "./content/types";
import { Architecture, ARCHITECTURE_ID } from "./components/Architecture";
import { Faq } from "./components/Faq";
import { Features, FEATURES_ID } from "./components/Features";
import { Footer } from "./components/Footer";
import { Header, type NavItem } from "./components/Header";
import { Hero } from "./components/Hero";
import { HowItWorks, HOW_IT_WORKS_ID } from "./components/HowItWorks";
import { QuickStart, QUICK_START_ID } from "./components/QuickStart";
import { Screenshot } from "./components/Screenshot";
import { UsedOn } from "./components/UsedOn";

/** Header links: the sections that have content, in page order, then the sponsor page. */
export function buildNav(content: SiteContent): NavItem[] {
  const nav: NavItem[] = [];
  const { howItWorks, architecture, features, quickStart } = content;
  if (howItWorks) nav.push({ label: howItWorks.navLabel ?? howItWorks.title, href: `#${HOW_IT_WORKS_ID}` });
  if (architecture) nav.push({ label: architecture.navLabel ?? architecture.title, href: `#${ARCHITECTURE_ID}` });
  if (features) nav.push({ label: features.navLabel ?? features.title, href: `#${FEATURES_ID}` });
  if (quickStart) nav.push({ label: quickStart.navLabel ?? quickStart.title, href: `#${QUICK_START_ID}` });
  if (content.product.sponsorUrl) nav.push({ label: "Support", href: content.product.sponsorUrl, external: true });
  return nav;
}

export function App({ content }: { content: SiteContent }) {
  const { product, hero, agent, screenshot, howItWorks, architecture, features, quickStart, usedOn, faq, footer, analytics } = content;
  return (
    <div id="top">
      <Header product={product} nav={buildNav(content)} />
      <main id="main">
        <Hero product={product} hero={hero} agent={agent} />
        {screenshot && <Screenshot section={screenshot} />}
        {howItWorks && <HowItWorks section={howItWorks} />}
        {architecture && <Architecture section={architecture} />}
        {features && <Features section={features} />}
        {quickStart && <QuickStart section={quickStart} agent={agent} />}
        {usedOn && usedOn.sites.length > 0 && <UsedOn section={usedOn} />}
        {faq && <Faq section={faq} />}
      </main>
      <Footer product={product} footer={footer} privacyNote={analytics?.privacyNote} />
    </div>
  );
}
