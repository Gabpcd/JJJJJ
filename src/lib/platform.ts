import { Capacitor } from '@capacitor/core'; // Périmètre de la coquille Capacitor : Android seul depuis le lot 7 (iOS = app Swift ios-native/, docs/mobile-swift/LOT7.md). Les branches iOS servent Safari iOS et le retour arrière.
import { toast } from 'sonner';
import { activeEditableField, keepNativeFieldVisible } from './nativeKeyboardViewport';

export type Platform = 'web' | 'ios' | 'android';

/** True when running inside a Capacitor native shell (iOS / Android). */
export function isNative(): boolean {
  return Capacitor.isNativePlatform();
}

/** True on iPhone/iPad Safari (web), not just Capacitor. */
export function isIOSBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/** True on Android Chrome/Firefox/etc. (web), not just Capacitor. */
export function isAndroidBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android/i.test(navigator.userAgent);
}

export function isIOS(): boolean {
  if (isNative() && Capacitor.getPlatform() === 'ios') return true;
  return isIOSBrowser();
}

export function isAndroid(): boolean {
  if (isNative() && Capacitor.getPlatform() === 'android') return true;
  return isAndroidBrowser();
}

/**
 * Detect the platform for UI-style purposes (transitions, safe-area, etc.).
 * Returns 'ios' or 'android' for BOTH Capacitor native AND mobile browsers,
 * so the Safari iOS web experience matches the Capacitor iOS app visually.
 * Desktop browsers still return 'web'.
 */
export function getPlatform(): Platform {
  if (Capacitor.isNativePlatform()) {
    return Capacitor.getPlatform() as 'ios' | 'android';
  }
  if (isIOSBrowser()) return 'ios';
  if (isAndroidBrowser()) return 'android';
  return 'web';
}

/** True when the PWA is installed / running in standalone mode. */
export function isStandalonePWA(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as any).standalone === true;
}

/**
 * Opens a URL in the appropriate way:
 * - Native: uses @capacitor/browser (in-app browser)
 * - Web: uses window.open
 */
export async function ouvrirLienExterne(url: string): Promise<void> {
  if (isNative()) {
    const { Browser } = await import('@capacitor/browser');
    await Browser.open({ url });
  } else {
    window.open(url, '_blank', 'noopener');
  }
}

/**
 * Share content using native share sheet or web fallback.
 */
export async function partagerContenu(options: {
  title: string;
  text?: string;
  url: string;
}): Promise<void> {
  if (isNative()) {
    try {
      const { Share } = await import('@capacitor/share');
      await Share.share({
        title: options.title,
        text: options.text,
        url: options.url,
        dialogTitle: options.title,
      });
    } catch {
      // User cancelled — ignore
    }
    return;
  }

  // Web: navigator.share or clipboard fallback
  if (navigator.share) {
    try {
      await navigator.share({
        title: options.title,
        text: options.text,
        url: options.url,
      });
    } catch {
      // User cancelled
    }
  } else {
    try {
      await navigator.clipboard.writeText(options.url);
      toast.success('Lien copié dans le presse-papiers');
    } catch {
      toast.error('Impossible de copier le lien');
    }
  }
}

/**
 * Open a location in Maps app (iOS), Google Maps, or Waze.
 * Falls back to Google Maps web on desktop.
 */
export function ouvrirNavigation(lat: number, lng: number, label?: string) {
  const encodedLabel = encodeURIComponent(label || 'Destination');
  const platform = getPlatform();

  return {
    plans: () => {
      const url = platform === 'ios'
        ? `maps:?q=${encodedLabel}&ll=${lat},${lng}`
        : `https://maps.google.com/maps?q=${lat},${lng}&label=${encodedLabel}`;
      if (isNative()) {
        import('@capacitor/browser').then(({ Browser }) => Browser.open({ url }));
      } else {
        window.open(url, '_blank');
      }
    },
    googleMaps: () => {
      const url = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
      if (isNative()) {
        import('@capacitor/browser').then(({ Browser }) => Browser.open({ url }));
      } else {
        window.open(url, '_blank');
      }
    },
    waze: () => {
      const url = `https://waze.com/ul?ll=${lat},${lng}&navigate=yes`;
      if (isNative()) {
        import('@capacitor/browser').then(({ Browser }) => Browser.open({ url }));
      } else {
        window.open(url, '_blank');
      }
    },
  };
}

/**
 * Configure keyboard behavior per-platform.
 * Call once at app startup on native.
 */
export async function configurerClavier(): Promise<void> {
  if (!isNative()) return;

  const listeners: Array<{ remove: () => Promise<void> }> = [];
  const retirerListenersDOM: Array<() => void> = [];
  let installationAnnulee = false;
  let focusTimer: number | undefined;
  try {
    const { Keyboard, KeyboardResize } = await import('@capacitor/keyboard');
    const platform = Capacitor.getPlatform();

    // Ce réglage est propre à iOS ; Android répond UNIMPLEMENTED et gère
    // le redimensionnement dans sa fenêtre native. Son refus ne doit pas
    // empêcher l'installation des événements du clavier.
    if (platform === 'ios') {
      try {
        await Keyboard.setResizeMode({ mode: KeyboardResize.Native });
      } catch {
        // Conserver les événements même si ce réglage optionnel est refusé.
      }
    }

    const tailleViewport = () => ({ width: window.innerWidth, height: window.innerHeight });
    let viewportSansClavier = tailleViewport();
    let viewportAvantReduction: ReturnType<typeof tailleViewport> | undefined;
    let etatClavier: 'ferme' | 'ouvert' | 'fermeture' = 'ferme';
    let hauteurClavier = 0;

    const hauteurVisible = () => {
      // La référence reste celle d'avant keyboardWillShow, même lorsque le
      // WebView a déjà été réduit au moment de keyboardDidShow. Si l'app a
      // tourné clavier ouvert, seule la géométrie actuelle est exploitable.
      const calculee = window.innerWidth === viewportSansClavier.width
        ? viewportSansClavier.height - hauteurClavier
        : Number.POSITIVE_INFINITY;
      return Math.min(
        window.innerHeight,
        window.visualViewport?.height ?? Number.POSITIVE_INFINITY,
        calculee > 0 ? calculee : Number.POSITIVE_INFINITY,
      );
    };

    const revealFocusedField = () => {
      // Attendre que le resize natif et les safe areas aient leur taille
      // finale. On ne déplace la zone scrollable que si le champ reste masqué.
      window.requestAnimationFrame(() => {
        if (installationAnnulee || etatClavier !== 'ouvert') return;
        window.requestAnimationFrame(() => {
          if (installationAnnulee || etatClavier !== 'ouvert') return;
          const field = activeEditableField();
          if (field) keepNativeFieldVisible(field, hauteurVisible());
        });
      });
    };

    const ouvrirClavier = (keyboardHeight: number) => {
      if (etatClavier !== 'ouvert') {
        const actuelle = tailleViewport();
        // Sur certaines plateformes, resize précède la notification native.
        // Une réduction à largeur constante peut déjà venir du clavier,
        // sans correspondre exactement à keyboardHeight (barres système).
        if (viewportAvantReduction?.width === actuelle.width) {
          viewportSansClavier = viewportAvantReduction;
        } else if (actuelle.width !== viewportSansClavier.width || actuelle.height > viewportSansClavier.height) {
          viewportSansClavier = actuelle;
        }
        viewportAvantReduction = undefined;
      }
      etatClavier = 'ouvert';
      hauteurClavier = keyboardHeight;
    };

    const onResize = () => {
      if (etatClavier === 'ferme') {
        const actuelle = tailleViewport();
        if (actuelle.width === viewportSansClavier.width && actuelle.height === viewportSansClavier.height) return;
        const reference = viewportAvantReduction ?? viewportSansClavier;
        viewportAvantReduction = actuelle.width === reference.width && actuelle.height < reference.height
          ? reference
          : undefined;
        viewportSansClavier = actuelle;
      } else if (etatClavier === 'ouvert') {
        revealFocusedField();
      }
    };
    const onFocusIn = () => {
      if (etatClavier !== 'ouvert') return;
      window.clearTimeout(focusTimer);
      focusTimer = window.setTimeout(revealFocusedField, 60);
    };
    window.addEventListener('resize', onResize);
    retirerListenersDOM.push(() => window.removeEventListener('resize', onResize));
    const visualViewport = window.visualViewport;
    visualViewport?.addEventListener('resize', onResize);
    retirerListenersDOM.push(() => visualViewport?.removeEventListener('resize', onResize));
    document.addEventListener('focusin', onFocusIn);
    retirerListenersDOM.push(() => document.removeEventListener('focusin', onFocusIn));

    listeners.push(await Keyboard.addListener('keyboardWillShow', ({ keyboardHeight }) => ouvrirClavier(keyboardHeight)));
    listeners.push(await Keyboard.addListener('keyboardDidShow', ({ keyboardHeight }) => {
      ouvrirClavier(keyboardHeight);
      revealFocusedField();
    }));
    listeners.push(await Keyboard.addListener('keyboardWillHide', () => {
      etatClavier = 'fermeture';
      window.clearTimeout(focusTimer);
    }));
    listeners.push(await Keyboard.addListener('keyboardDidHide', () => {
      etatClavier = 'ferme';
      hauteurClavier = 0;
      viewportAvantReduction = undefined;
      const memoriserViewportRestaure = () => {
        const actuelle = tailleViewport();
        // didHide peut précéder la restauration du WebView. Une hauteur
        // encore réduite ne doit pas devenir la référence du prochain show.
        if (actuelle.width !== viewportSansClavier.width || actuelle.height >= viewportSansClavier.height) {
          viewportSansClavier = actuelle;
        }
      };
      memoriserViewportRestaure();
      window.requestAnimationFrame(() => {
        if (installationAnnulee || etatClavier !== 'ferme') return;
        memoriserViewportRestaure();
      });
    }));
  } catch {
    installationAnnulee = true;
    window.clearTimeout(focusTimer);
    retirerListenersDOM.forEach(retirer => retirer());
    // Une installation partielle ne doit pas conserver un listener isolé.
    await Promise.allSettled(listeners.map(listener => Promise.resolve().then(() => listener.remove())));
  }
}

/**
 * Gets current GPS position using native plugin or web API.
 */
export async function obtenirPosition(): Promise<{ lat: number; lng: number; precisionM: number }> {
  if (isNative()) {
    const { Geolocation } = await import('@capacitor/geolocation');
    await Geolocation.requestPermissions();
    const pos = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 15000 });
    return {
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      precisionM: pos.coords.accuracy,
    };
  }

  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Géolocalisation non supportée'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          precisionM: pos.coords.accuracy,
        }),
      (err) => reject(err),
      { enableHighAccuracy: true, timeout: 15000 }
    );
  });
}

/**
 * Pick a photo from camera or gallery.
 * Native: uses @capacitor/camera. Web: falls back to file input.
 */
export async function prendrePhoto(): Promise<{ dataUrl: string } | null> {
  if (isNative()) {
    const { Camera, CameraResultType, CameraSource } = await import('@capacitor/camera');
    const photo = await Camera.getPhoto({
      resultType: CameraResultType.DataUrl,
      // Le bouton appelant est explicitement « Prendre une photo ». Ouvrir
      // directement la caméra évite la feuille Capacitor non localisée
      // « From Photos / Take Picture », la galerie ayant sa propre action.
      source: CameraSource.Camera,
      quality: 80,
    });
    return photo.dataUrl ? { dataUrl: photo.dataUrl } : null;
  }
  return null;
}
