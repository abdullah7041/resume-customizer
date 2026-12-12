import { useEffect, useRef, useState, lazy, Suspense } from "react";
import { MotionConfig, LazyMotion } from "framer-motion";
import Header from "./components/Layout/Header";
import MainContent from "./components/Layout/MainContent";
import Footer from "./components/Layout/Footer";

import EnvironmentBadge from "./components/ui/EnvironmentBadge";
import OfflineIndicator from "./components/ui/OfflineIndicator";
import { DirectionProvider } from "./components/providers/DirectionProvider";
import { ConsentBanner } from "./components/compliance/ConsentBanner";
import { migrateStorageKeys } from "./lib/utils/storage-migration";
import { useUserCredits } from "./hooks/useUserCredits";
import { useOnboardingTour } from "./hooks/useOnboardingTour";
import { HRSuperSaudProvider } from "@/features/hr-super-saud/HRSuperSaudProvider";
import { useResumeStore } from "./lib/stores/resumeStore";
import OnboardingChat from "./components/onboarding/OnboardingChat";
import { isOnboarded, markOnboarded } from "./lib/onboarding/onboardedFlag";

// Route pages are path-gated, so lazy-load them out of the entry chunk instead
// of eagerly bundling on every visit. OnboardingChat stays eager: it is the
// first-run gate's initial paint, so a Suspense flash there would be visible.
const PrivacyPolicy = lazy(() => import("./pages/PrivacyPolicy").then((m) => ({ default: m.PrivacyPolicy })));
const TermsOfService = lazy(() => import("./pages/TermsOfService").then((m) => ({ default: m.TermsOfService })));
const RefundPolicy = lazy(() => import("./pages/RefundPolicy").then((m) => ({ default: m.RefundPolicy })));
const AdminFeedbackPage = lazy(() => import("./pages/AdminFeedbackPage").then((m) => ({ default: m.AdminFeedbackPage })));
const UpgradeModal = lazy(() => import("./components/Credits/UpgradeModal").then((m) => ({ default: m.UpgradeModal })));
// Shown as an in-app overlay when a signed-in / guest user clicks a header
// marketing link (How it works / Pricing / FAQ). Same chunk as MainContent's
// landing import, so no extra bundle.
const LandingPage = lazy(() => import("./pages/LandingPage"));
const HRSuperSaudOverlay = lazy(() => import("@/features/hr-super-saud/HRSuperSaudOverlay").then((m) => ({ default: m.HRSuperSaudOverlay })));
import { useAuth } from "./hooks/useAuth";
import { FeedbackPromptController } from "./components/Feedback/FeedbackPromptController";
import { useFeatureFlag } from "./hooks/useFeatureFlag";

// Launch flag: mascot hidden for launch (decision 2026-07-06). Flip to true to re-enable.
const ENABLE_HR_MASCOT = false;

const GUEST_MODE_STORAGE_KEY = "watheq:guestMode";
const GUEST_MODE_CHANGED_EVENT = "watheq:guestModeChanged";
// Set once a signed-out visitor leaves the landing page (Get started / guest preview).
const LANDING_SEEN_STORAGE_KEY = "watheq:landingSeen";
// Fired by the landing "Get started" CTA when a new signed-out visitor should enter
// the first-run onboarding chat instead of jumping straight into the guest workspace.
const ENTER_ONBOARDING_EVENT = "watheq:enter-onboarding";

// Feature-flags dashboard. Reachable in dev always, and in prod for signed-in
// admins (the page self-gates via app_metadata.role, mirroring AdminFeedbackPage).
// Lazy so it stays out of the initial chunk.
const DevFlagsPage = lazy(() => import("./pages/DevFlagsPage"));
const GeideaSandboxPage = lazy(() => import("@/pages/GeideaSandboxPage"));
const CheckoutPage = lazy(() => import("@/pages/CheckoutPage"));

const getCurrentPath = () => {
  if (typeof window === "undefined") return "/";
  if (window.location.pathname === "/" && sessionStorage.getItem("watheq:checkoutReturn")) return "/checkout";
  return window.location.pathname === "/checkout/" ? "/checkout" : window.location.pathname;
};

function linkedLandingSection() {
  if (typeof window === "undefined" || window.location.pathname !== "/") return null;
  const { hash } = window.location;
  return hash === "#mj2-pricing" || hash === "#mj2-demo" || hash === "#mj2-faq" ? hash.slice(1) : null;
}

export default function App() {
  const { user } = useAuth();
  const [currentPath, setCurrentPath] = useState(getCurrentPath);
  const [guestModeActive, setGuestModeActive] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem(GUEST_MODE_STORAGE_KEY) === "true";
  });
  // Header marketing links (How it works / Pricing / FAQ) open the landing page
  // as an in-app overlay scrolled to the requested section. null = not showing.
  const [landingSection, setLandingSection] = useState<string | null>(linkedLandingSection);
  const workspaceScrollYRef = useRef<number | null>(null);
  const clearLanding = () => {
    if (linkedLandingSection()) {
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    }
    setLandingSection(null);
  };
  const hasResume = useResumeStore((state) => Boolean(state.originalResume || state.parsedResumeText));

  // First-run onboarding gate (profile state, not device). The localStorage flag
  // breaks the loop for a user who skips every slot (no resume + no intent).
  const [onboardedFlag, setOnboardedFlag] = useState(isOnboarded);
  const [onboardingGateActive, setOnboardingGateActive] = useState(
    () => {
      const resumeState = useResumeStore.getState();
      return (
        !isOnboarded() &&
        !(resumeState.originalResume || resumeState.parsedResumeText) &&
        !resumeState.searchIntent
      );
    }
  );
  const onboardingChatEnabled = useFeatureFlag("onboardingChat");
  const hrOverlayEnabled = useFeatureFlag("hrSuperSaudOverlay");
  // A signed-out visitor sees the landing page FIRST; onboarding opens only after they
  // click a "Get started" CTA (which fires ENTER_ONBOARDING_EVENT / sets landingSeen).
  // Signed-in new users are unaffected — they never see the landing page, so their
  // onboarding still opens on entry.
  const [enteredApp, setEnteredApp] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem(LANDING_SEEN_STORAGE_KEY) === "true";
  });
  const [pricingEntry] = useState(() => currentPath === "/" && new URLSearchParams(window.location.search).get("start") === "match");
  const needsOnboarding =
    !pricingEntry && landingSection === null &&
    onboardingChatEnabled &&
    onboardingGateActive &&
    !onboardedFlag &&
    (Boolean(user) || enteredApp);

  // Run storage migration once on app initialization
  useEffect(() => {
    migrateStorageKeys();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    const handleLocationChange = () => {
      setCurrentPath(getCurrentPath());
      setLandingSection(linkedLandingSection());
    };
    const handleGuestModeChange = () => {
      setGuestModeActive(window.localStorage.getItem(GUEST_MODE_STORAGE_KEY) === "true");
    };
    const handleViewLanding = (event: Event) => {
      const section = (event as CustomEvent<{ section?: string }>).detail?.section ?? "top";
      workspaceScrollYRef.current = window.scrollY;
      setLandingSection(section);
    };
    const handleEnterOnboarding = () => {
      clearLanding();
      window.localStorage.setItem(LANDING_SEEN_STORAGE_KEY, "true");
      setEnteredApp(true);
    };
    window.addEventListener("popstate", handleLocationChange);
    window.addEventListener("watheq:navigate", handleLocationChange);
    window.addEventListener(GUEST_MODE_CHANGED_EVENT, handleGuestModeChange);
    window.addEventListener("watheq:view-landing", handleViewLanding);
    window.addEventListener(ENTER_ONBOARDING_EVENT, handleEnterOnboarding);

    return () => {
      window.removeEventListener("popstate", handleLocationChange);
      window.removeEventListener("watheq:navigate", handleLocationChange);
      window.removeEventListener(GUEST_MODE_CHANGED_EVENT, handleGuestModeChange);
      window.removeEventListener("watheq:view-landing", handleViewLanding);
      window.removeEventListener(ENTER_ONBOARDING_EVENT, handleEnterOnboarding);
    };
  }, []);

  useEffect(() => {
    if (landingSection !== null || workspaceScrollYRef.current === null) return undefined;

    const workspaceScrollY = workspaceScrollYRef.current;
    workspaceScrollYRef.current = null;
    const frame = window.requestAnimationFrame(() => {
      window.scrollTo({ top: workspaceScrollY, behavior: "auto" });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [landingSection]);

  // Credit system integration
  const { showUpgrade, setShowUpgrade, upgradeDismissedKey } = useUserCredits();

  // Onboarding tour (Joyride removed — run is permanently false)
  const { run } = useOnboardingTour();
  const isStaticPage = currentPath === "/privacy" || currentPath === "/terms" || currentPath === "/refund" || currentPath === "/admin/feedback" || currentPath === "/dev/flags" || currentPath === "/dev/payments" || currentPath === "/checkout";
  const isSignedOutLanding = !user && !needsOnboarding && !guestModeActive && currentPath === "/";
  // In-app landing overlay for signed-in / guest users (header marketing links).
  // Not applicable on static pages, during onboarding, or when the signed-out
  // landing is already showing.
  const showLandingOverride = landingSection !== null && !isStaticPage && !needsOnboarding && !isSignedOutLanding;

  return (
    <MotionConfig reducedMotion="user">
      {/* LazyMotion: load framer-motion's DOM features from a dedicated async chunk
          (src/lib/motion-features.ts) once at the root, so components use the lightweight
          `m` primitive and the ~40KB feature bundle is fetched after first paint instead
          of blocking it. */}
      <LazyMotion features={() => import("@/lib/motion-features").then((mod) => mod.default)}>
      <DirectionProvider>
        <HRSuperSaudProvider>
          <div id="app-root" className="relative flex min-h-screen flex-col overflow-x-hidden bg-noise bg-[color:var(--bg)] dark:bg-gradient-to-b dark:from-[rgba(10,63,38,0.93)] dark:via-[rgba(11,58,48,0.96)] dark:to-[rgba(12,46,37,0.97)]">
            <OfflineIndicator />
            <EnvironmentBadge />
            {!isSignedOutLanding && !showLandingOverride && currentPath !== "/checkout" && (
              <Header
                showDecorativeSkyline={!isStaticPage}
                showMarketingNav={!isStaticPage && !needsOnboarding}
              />
            )}

            <Suspense fallback={null}>
              {currentPath === "/privacy" ? (
                <PrivacyPolicy />
              ) : currentPath === "/terms" ? (
                <TermsOfService />
              ) : currentPath === "/refund" ? (
                <RefundPolicy />
              ) : currentPath === "/admin/feedback" ? (
                <AdminFeedbackPage />
              ) : currentPath === "/dev/flags" ? (
                <DevFlagsPage />
              ) : currentPath === "/dev/payments" ? (
                <GeideaSandboxPage />
              ) : currentPath === "/checkout" ? (
                <CheckoutPage />
              ) : needsOnboarding ? (
                <main className="relative z-10 flex flex-1 items-start justify-center px-4 py-8 sm:items-center sm:py-12">
                  <OnboardingChat
                    onComplete={() => {
                      if (!user && typeof window !== "undefined") {
                        window.localStorage.setItem(GUEST_MODE_STORAGE_KEY, "true");
                        setGuestModeActive(true);
                        window.dispatchEvent(new Event(GUEST_MODE_CHANGED_EVENT));
                      }
                      markOnboarded();
                      setOnboardedFlag(true);
                      setOnboardingGateActive(false);
                    }}
                  />
                </main>
              ) : showLandingOverride ? (
                <LandingPage
                  initialSection={landingSection ?? undefined}
                  onGetStarted={clearLanding}
                  showSignIn={!user}
                />
              ) : (
                <MainContent />
              )}
            </Suspense>
            {!needsOnboarding && !isSignedOutLanding && !showLandingOverride && currentPath !== "/checkout" && <Footer />}
            {currentPath !== "/checkout" && <ConsentBanner inline={isSignedOutLanding || showLandingOverride} />}
            <FeedbackPromptController />

            {/* Credit pack dialog for low balances */}
            {showUpgrade && currentPath !== "/checkout" && (
              <Suspense fallback={null}>
                <UpgradeModal
                  isOpen={showUpgrade}
                  onClose={() => setShowUpgrade(false)}
                  dismissKey={upgradeDismissedKey || ''}
                />
              </Suspense>
            )}

            {ENABLE_HR_MASCOT && !isStaticPage && hrOverlayEnabled && (
              <Suspense fallback={null}>
                <HRSuperSaudOverlay isOnboardingActive={run} forceMinimized={!hasResume} />
              </Suspense>
            )}
          </div>
        </HRSuperSaudProvider>
      </DirectionProvider>
      </LazyMotion>
    </MotionConfig>
  );
}
