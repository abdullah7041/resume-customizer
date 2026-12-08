import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import LandingPage from '../pages/LandingPage';

const paymentConfig = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/usePaymentConfig', () => ({ usePaymentConfig: paymentConfig }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: {
      language: 'en',
      dir: () => 'ltr',
    },
    t: (key: string, options?: { returnObjects?: boolean }) => {
      if (options?.returnObjects) {
        if (key === 'landing.majlis.changedList') {
          return [
            { text: 'Specific job-ad keywords surfaced.' },
            { text: 'No fake metrics were added.' },
          ];
        }
        if (key === 'landing.productWalkthrough.actionDemo.changes') {
          return [
            'Specific job-ad keywords surfaced.',
            'No fake metrics were added.',
          ];
        }
        return [];
      }
      const translations: Record<string, string> = {
        'pricing.pack.title': '100 extra credits',
        'pricing.page.heading': 'Tailor your CV for the jobs you want',
        'pricing.page.freeTitle': 'Free',
        'pricing.pack.free': 'SAR 0 · 20 credits each month for eligible accounts',
        'pricing.page.continueLabel': 'Continue to checkout',
        'pricing.pack.price': '29 SAR · one-time payment',
        'pricing.pack.cta': 'Buy 100 credits',
        'pricing.checkout.disabled': 'Checkout is currently unavailable.',
        'landing.comparison.title': 'Compare proof, not just templates.',
        'landing.comparison.eyebrow': 'Workflow comparison',
        'landing.comparison.subtitle': 'See how Watheq protects evidence and scores fit.',
        'landing.comparison.watheq': 'Watheq',
        'landing.comparison.genericResumeBuilder': 'Generic Resume Builder',
        'landing.comparison.keywordScanner': 'Keyword Scanner',
        'landing.comparison.manualEditing': 'Manual Editing',
        'landing.comparison.features.vision2030': 'Vision 2030 Alignment',
        'landing.comparison.features.antiHallucination': 'Evidence Protection',
        'landing.comparison.features.clarification': 'Ask-before-rewrite clarification',
        'landing.comparison.features.fitScoring': 'Evidence-based fit scoring before rewriting',
        'landing.comparison.features.jobMatch': 'AI Job Match',
        'landing.comparison.features.atsPassRate': 'ATS and Job-Ad Alignment',
        'landing.comparison.features.interviewPrep': 'Interview Preparation',
        'landing.comparison.values.yes': 'Yes',
        'landing.comparison.values.no': 'No',
        'landing.comparison.values.partial': 'Partial',
        'landing.comparison.values.watheqAts': 'Evidence-aware alignment',
        'landing.comparison.values.resumeBuilderAts': 'Template-focused',
        'landing.comparison.values.keywordScannerAts': 'Keyword signals only',
        'landing.comparison.values.manualEditingAts': 'Depends on review',
        'landing.comparison.values.watheqClarification': 'Asks when proof is missing',
        'landing.comparison.values.resumeBuilderClarification': 'No structured questions',
        'landing.comparison.values.keywordScannerClarification': 'Flags keywords only',
        'landing.comparison.values.manualEditingClarification': 'Depends on reviewer',
        'landing.comparison.values.watheqFitScoring': 'Scores evidence before rewriting',
        'landing.comparison.values.resumeBuilderFitScoring': 'Template-first guidance',
        'landing.comparison.values.keywordScannerFitScoring': 'Keyword count focus',
        'landing.comparison.values.manualEditingFitScoring': 'Manual judgment',
        'landing.productWalkthrough.finalEyebrow': 'Ready',
        'landing.productWalkthrough.finalTitle': 'Start with your next application',
        'landing.productWalkthrough.cta': 'Get Started',
        'landing.productWalkthrough.actionDemo.eyebrow': 'See it in action',
        'landing.productWalkthrough.actionDemo.heroLink': 'See it in action',
        'landing.productWalkthrough.actionDemo.title': 'Watch a weak bullet become proof-led.',
        'landing.productWalkthrough.actionDemo.subtitle': 'See Watheq preserve truth while improving the application.',
        'landing.productWalkthrough.actionDemo.sampleLabel': 'Sample resume context',
        'landing.productWalkthrough.actionDemo.sampleTitle': 'Senior Business Analyst application',
        'landing.productWalkthrough.actionDemo.weakLabel': 'Before',
        'landing.productWalkthrough.actionDemo.optimizedLabel': 'Optimized',
        'landing.productWalkthrough.actionDemo.showOptimized': 'Show optimized',
        'landing.productWalkthrough.actionDemo.showWeak': 'Show before',
        'landing.productWalkthrough.actionDemo.weakBullet': 'Prepared weekly reports and dashboards for management.',
        'landing.productWalkthrough.actionDemo.optimizedBullet': 'Built weekly Power BI dashboards for leadership follow-ups.',
        'landing.productWalkthrough.actionDemo.jobContextLabel': 'Target job signal',
        'landing.productWalkthrough.actionDemo.jobContext': 'The role asks for KPI reporting and Power BI.',
        'landing.productWalkthrough.actionDemo.questionLabel': 'Watheq asks before adding numbers',
        'landing.productWalkthrough.actionDemo.question': 'Can you verify the dashboard scope?',
        'landing.productWalkthrough.actionDemo.changedTitle': 'What changed',
        'landing.productWalkthrough.actionDemo.verifyNote': 'Sample only.',
      };
      return translations[key] ?? key;
    },
  }),
}));

vi.mock('framer-motion', () => ({
  motion: new Proxy(
    {},
    {
      get: (_target, tag: string) =>
        ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
          React.createElement(tag, props, children),
    }
  ),
  useReducedMotion: () => true,
}));

vi.mock('../lib/assets', () => ({
  getSkylineUrls: () => ({
    desktop: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
    mobile: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
  }),
}));



describe('Landing pricing and comparison placement', () => {
  it('keeps full pricing and comparison available on the public landing page', () => {
    paymentConfig.mockReturnValue({ enabled: true, environment: 'live' });
    render(<LandingPage onGetStarted={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'Compare proof, not just templates.' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Generic builder' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Keyword scanner' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Manual editing' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Tailor your CV for the jobs you want' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Free' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '100 extra credits' })).toBeInTheDocument();
    expect(screen.getByText(/SAR 0 · 20 credits/)).toBeInTheDocument();
    expect(screen.getByText('29 SAR · one-time payment')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Continue to checkout' })).toHaveAttribute('href', '/checkout?pack=extra-100&lang=en');
    expect(screen.queryByText('Native Arabic Support')).not.toBeInTheDocument();
    expect(screen.queryByText('Professional Templates')).not.toBeInTheDocument();
    expect(screen.queryByText(RegExp(['Generic', 'Tool', 'A'].join(' '), 'i'))).not.toBeInTheDocument();
  });

  it('keeps the one-time price visible if checkout is unavailable', () => {
    paymentConfig.mockReturnValue({ enabled: false, environment: 'live' });
    render(<LandingPage onGetStarted={vi.fn()} />);

    expect(screen.getByText('29 SAR · one-time payment')).toBeInTheDocument();
    expect(screen.getByText('Checkout is currently unavailable.')).toBeInTheDocument();
    expect(screen.queryByText(/waitlist|month · planned/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Continue to checkout' })).not.toBeInTheDocument();
  });

  it('lets visitors compare a weak sample with an optimized proof-led version', () => {
    render(<LandingPage onGetStarted={vi.fn()} />);

    expect(screen.getByRole('link', { name: 'The proof' })).toHaveAttribute('href', '#mj2-demo');
    expect(screen.getByRole('heading', { name: 'One weak line, rewritten honestly.' })).toBeInTheDocument();
    expect(screen.getByText('Prepared weekly reports and dashboards for management.')).toBeInTheDocument();

    const optimizedButton = screen.getByRole('button', { name: 'Optimized' });
    fireEvent.click(optimizedButton);

    expect(optimizedButton).toHaveClass('is-active');
    expect(screen.getByText('Built weekly Power BI dashboards that helped leadership track KPI trends and prioritize stakeholder follow-ups across business units.')).toBeInTheDocument();
    expect(screen.getByText('Specific job-ad keywords surfaced.')).toBeInTheDocument();
  });
});
