import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import App from '../App';

const headerProps = vi.hoisted(() => ({
  calls: [] as Array<{ showDecorativeSkyline?: boolean; showMarketingNav?: boolean }>,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => {
      const translations: Record<string, string> = {
        'privacy.title': 'Privacy Policy',
        'privacy.lastUpdated': 'Last Updated',
        'privacy.sections.intro.title': 'Introduction',
        'privacy.sections.intro.content': 'Intro content',
        'privacy.sections.controller.title': 'Data Controller',
        'privacy.sections.controller.name': 'Watheq',
        'privacy.sections.controller.address': 'Riyadh',
        'privacy.sections.controller.email': 'privacy@watheqai.app',
        'privacy.sections.dataCollected.title': 'Data We Collect',
        'privacy.sections.dataCollected.personal.title': 'Personal Data',
        'privacy.sections.dataCollected.personal.items.name': 'Full name',
        'privacy.sections.dataCollected.personal.items.email': 'Email address',
        'privacy.sections.dataCollected.personal.items.phone': 'Phone number',
        'privacy.sections.dataCollected.personal.items.resume': 'Resume content',
        'privacy.sections.dataCollected.technical.title': 'Technical Data',
        'privacy.sections.dataCollected.technical.items.ip': 'IP address',
        'privacy.sections.dataCollected.technical.items.browser': 'Browser',
        'privacy.sections.dataCollected.technical.items.device': 'Device',
        'privacy.sections.purpose.title': 'Purpose of Processing',
        'privacy.sections.purpose.items.service': 'Service',
        'privacy.sections.purpose.items.improvement': 'Improvement',
        'privacy.sections.purpose.items.communication': 'Communication',
        'privacy.sections.purpose.items.legal': 'Legal',
        'privacy.sections.legalBasis.title': 'Legal Basis',
        'privacy.sections.legalBasis.content': 'Legal basis content',
        'privacy.sections.rights.title': 'Your Rights',
        'privacy.sections.rights.access.title': 'Access',
        'privacy.sections.rights.access.description': 'Access description',
        'privacy.sections.rights.rectification.title': 'Rectification',
        'privacy.sections.rights.rectification.description': 'Rectification description',
        'privacy.sections.rights.deletion.title': 'Deletion',
        'privacy.sections.rights.deletion.description': 'Deletion description',
        'privacy.sections.rights.portability.title': 'Portability',
        'privacy.sections.rights.portability.description': 'Portability description',
        'privacy.sections.rights.withdraw.title': 'Withdraw',
        'privacy.sections.rights.withdraw.description': 'Withdraw description',
        'privacy.sections.rights.complaint.title': 'Complaint',
        'privacy.sections.rights.complaint.description': 'Complaint description',
        'privacy.sections.retention.title': 'Data Retention',
        'privacy.sections.retention.content': 'Retention content',
        'privacy.sections.crossBorder.title': 'Cross-Border Data Transfers',
        'privacy.sections.crossBorder.content': 'Cross-border content',
        'privacy.sections.contact.title': 'Contact Us',
        'privacy.sections.contact.content': 'Contact content',
        'privacy.sections.contact.button': 'Contact Privacy Team',
        'privacy.sdaiaReference': 'SDAIA reference',
        'pricing.checkout.summary': '100 credits · SAR 29',
        'footer.linksLabel': 'Legal links',
        'footer.links.privacy': 'Privacy Policy',
        'footer.links.contact': 'Contact Us',
      };
      return translations[key] ?? (typeof fallback === 'string' ? fallback : key);
    },
    i18n: { language: 'en', dir: () => 'ltr' },
  }),
}));

vi.mock('../components/Layout/Header', () => ({
  default: (props: { showDecorativeSkyline?: boolean; showMarketingNav?: boolean }) => {
    headerProps.calls.push(props);
    return <header>Header</header>;
  },
}));

// App calls useAuth() at the top; without a provider it throws. Mirror the mock the
// other App-rendering tests use (App.onboarding, MainContent).
const account = vi.hoisted(() => ({ signedIn: false }));
vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({ user: account.signedIn ? { id: "member" } : null, loading: false, signInWithGoogle: vi.fn() }),
}));

vi.mock('../components/Layout/MainContent', () => ({
  default: () => <main>Workspace</main>,
}));

vi.mock('../pages/LandingPage', () => ({
  default: ({ initialSection, onGetStarted }: { initialSection?: string; onGetStarted: () => void }) => (
    <main>
      <span>Landing section: {initialSection}</span>
      <button type="button" onClick={onGetStarted}>Return to workspace</button>
    </main>
  ),
}));

vi.mock('../components/onboarding/OnboardingChat', () => ({
  default: ({ onComplete }: { onComplete?: () => void }) => (
    <button type="button" onClick={onComplete}>
      Complete onboarding
    </button>
  ),
}));

vi.mock('../pages/AdminFeedbackPage', () => ({
  AdminFeedbackPage: () => <main>Admin feedback dashboard</main>,
}));

vi.mock('../components/compliance/ConsentBanner', () => ({
  ConsentBanner: () => <div>Consent Banner</div>,
}));

vi.mock('../components/ui/EnvironmentBadge', () => ({
  default: () => null,
}));

vi.mock('../components/ui/OfflineIndicator', () => ({
  default: () => null,
}));

vi.mock('../components/ui/UserProgressNav', () => ({
  UserProgressNav: () => null,
}));

vi.mock('../components/Credits/UpgradeModal', () => ({
  UpgradeModal: () => null,
}));

vi.mock('../components/providers/DirectionProvider', () => ({
  DirectionProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock('../hooks/useUserCredits', () => ({
  useUserCredits: () => ({
    credits: { remaining: 10 },
    showUpgrade: false,
    setShowUpgrade: vi.fn(),
    upgradeDismissedKey: null,
  }),
}));

vi.mock('../hooks/useOnboardingTour', () => ({
  useOnboardingTour: () => ({
    run: false,
    steps: [],
    stepIndex: 0,
    handleEvent: vi.fn(),
    startTour: vi.fn(),
    resetTour: vi.fn(),
  }),
}));

vi.mock('../lib/utils/storage-migration', () => ({
  migrateStorageKeys: vi.fn(),
}));

const setPath = (path: string) => {
  window.history.pushState({}, '', path);
};

describe('App compliance navigation', () => {
  beforeEach(() => {
    account.signedIn = false;
    setPath('/');
    headerProps.calls.length = 0;
    window.localStorage.clear();
    window.sessionStorage.clear();
    // Returning user: skip the first-run onboarding gate so the workspace renders.
    window.localStorage.setItem('watheq:onboarded', 'true');
    window.localStorage.setItem('watheq:guestMode', 'true');
  });

  it.each([false, true])('opens direct landing anchors with signedIn=%s', async signedIn => {
    account.signedIn = signedIn;
    for (const id of ['mj2-demo', 'mj2-pricing', 'mj2-faq']) {
      setPath('/?lang=en#' + id);
      const view = render(<App />);
      expect(await screen.findByText('Landing section: ' + id)).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: /return to workspace/i }));
      expect(await screen.findByText('Workspace')).toBeVisible();
      expect(location.hash).toBe('');
      view.unmount();
    }
  });

  it('keeps the upload journey open after the start parameter is consumed', () => {
    account.signedIn = true;
    localStorage.clear();
    setPath('/?start=match&lang=en');
    const view = render(<App />);
    expect(screen.getByText('Workspace')).toBeVisible();
    window.history.replaceState({}, '', '/?lang=en');
    view.rerender(<App />);
    expect(screen.getByText('Workspace')).toBeVisible();
  });

  it('resumes checkout after OAuth returns to the configured root URL', async () => {
    window.sessionStorage.setItem('watheq:checkoutReturn', '?checkout=1');
    render(<App />);
    expect(await screen.findByRole('link', { name: /privacy/i })).toHaveAttribute('href', '/privacy?lang=en');
    expect(screen.queryByText('Workspace')).not.toBeInTheDocument();
  });

  it('renders workspace for the default app path', () => {
    window.localStorage.setItem('watheq:guestMode', 'true');
    render(<App />);

    expect(screen.getByText('Workspace')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /privacy policy/i })).toHaveAttribute('href', '/privacy');
    expect(headerProps.calls.at(-1)?.showMarketingNav).toBe(true);
  });

  it('renders the privacy policy at /privacy', async () => {
    setPath('/privacy');
    render(<App />);

    expect(await screen.findByRole('heading', { name: /privacy policy/i })).toBeInTheDocument();
    expect(screen.queryByText('Workspace')).not.toBeInTheDocument();
    expect(headerProps.calls.at(-1)?.showDecorativeSkyline).toBe(false);
    expect(headerProps.calls.at(-1)?.showMarketingNav).toBe(false);
  });

  it('renders the terms of service at /terms', async () => {
    setPath('/terms');
    render(<App />);

    expect(await screen.findByRole('heading', { name: /terms of service/i })).toBeInTheDocument();
    expect(screen.queryByText('Workspace')).not.toBeInTheDocument();
    expect(headerProps.calls.at(-1)?.showDecorativeSkyline).toBe(false);
  });

  it('renders the admin feedback dashboard at /admin/feedback', async () => {
    setPath('/admin/feedback');
    render(<App />);

    expect(await screen.findByText('Admin feedback dashboard')).toBeInTheDocument();
    expect(screen.queryByText('Workspace')).not.toBeInTheDocument();
    expect(headerProps.calls.at(-1)?.showDecorativeSkyline).toBe(false);
  });

  it('routes sandbox payments to the restricted page outside onboarding', async () => {
    window.localStorage.removeItem('watheq:onboarded');
    window.localStorage.setItem('watheq:landingSeen', 'true');
    setPath('/dev/payments');
    render(<App />);

    expect(await screen.findByText('Sandbox checkout is restricted to administrators.')).toBeInTheDocument();
    expect(screen.queryByText('Workspace')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /complete onboarding/i })).not.toBeInTheDocument();
    expect(headerProps.calls.at(-1)?.showMarketingNav).toBe(false);
  });

  it('keeps the normal app shell visible after signed-out onboarding enters guest mode', async () => {
    window.localStorage.removeItem('watheq:onboarded');
    // Signed-out onboarding now opens only after the visitor enters from the landing
    // page ("Get started"); simulate that so the first-run gate is active.
    window.localStorage.setItem('watheq:landingSeen', 'true');

    render(<App />);

    expect(headerProps.calls.at(-1)?.showMarketingNav).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /complete onboarding/i }));

    expect(await screen.findByText('Workspace')).toBeInTheDocument();
    expect(screen.getByText('Header')).toBeInTheDocument();
  });

  it('restores the workspace scroll position after closing the landing overlay', async () => {
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(640);
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0);
      return 1;
    });

    render(<App />);
    fireEvent(window, new CustomEvent('watheq:view-landing', { detail: { section: 'mj2-pricing' } }));

    expect(await screen.findByText('Landing section: mj2-pricing')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /return to workspace/i }));

    expect(await screen.findByText('Workspace')).toBeInTheDocument();
    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 640, behavior: 'auto' }));
  });
});
vi.mock('@/hooks/usePaymentConfig', () => ({ usePaymentConfig: () => ({ enabled: false, priceSar: 29, credits: 100, environment: 'sandbox' }) }));
