// @vitest-environment happy-dom
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Fork: the view menu's "Go to furthest page" entry (and its reset button).
 * The tracking itself is tested with useFileSync.
 */

let mockConfig: Record<string, unknown> = {};
const mockNavigateToLogin = vi.fn();
const mockDispatch = vi.fn();

let mockSyncStatus = {
  providers: [{ kind: 'webdav', name: 'WebDAV', lastSyncedAt: 1, syncing: false, failed: false }],
  syncing: false,
  failed: false,
  lastSyncedAt: 1,
  needsSignIn: false,
  label: 'Synced 2 minutes ago',
};

const mockBookData = {
  isFixedLayout: false,
  bookDoc: {
    dir: undefined as string | undefined,
    rendition: { layout: 'reflowable' },
    sections: [{ pageSpread: '' }],
  },
};

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { hasAmbientLightSensor: false } }),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ themeMode: 'auto', isDarkMode: false, setThemeMode: vi.fn() }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => ({ book: {}, renderer: { setAttribute: vi.fn() } }),
    getViewSettings: () => ({
      scrolled: false,
      scrolledDirection: 'vertical',
      webtoonMode: false,
      paragraphMode: { enabled: false },
      zoomLevel: 100,
      contrast: 100,
      zoomMode: 'fit-page',
      spreadMode: 'auto',
      keepCoverSpread: true,
      invertImgColorInDark: false,
      applyThemeToPDF: false,
      vertical: false,
      writingMode: 'auto',
    }),
    getViewState: () => ({}),
    getProgress: () => null,
    setViewSettings: vi.fn(),
    recreateViewer: vi.fn(),
  }),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({ getConfig: () => mockConfig, getBookData: () => mockBookData })),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    setSettingsDialogOpen: vi.fn(),
    setSettingsDialogBookKey: vi.fn(),
  }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (n: number) => n }));
vi.mock('@/hooks/useCloudSyncStatus', () => ({
  useCloudSyncStatus: () => mockSyncStatus,
}));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn() }));
vi.mock('@/components/vocabulary/VocabularyDialog', () => ({
  setVocabularyDialogVisible: vi.fn(),
}));
vi.mock('@/services/constants', () => ({
  MAX_ZOOM_LEVEL: 200,
  MIN_ZOOM_LEVEL: 50,
  ZOOM_STEP: 10,
  MAX_CONTRAST: 200,
  MIN_CONTRAST: 50,
  CONTRAST_STEP: 10,
}));
vi.mock('@/utils/style', () => ({ getStyles: vi.fn() }));
vi.mock('@/utils/nav', () => ({ navigateToLogin: (...a: unknown[]) => mockNavigateToLogin(...a) }));
vi.mock('@/utils/webtoon', () => ({ getScrollGapAttr: vi.fn() }));
vi.mock('@/app/reader/hooks/useCapturedTurn', () => ({ applyPageTurnAttributes: vi.fn() }));
vi.mock('@/utils/config', () => ({ getMaxInlineSize: () => 720 }));
vi.mock('@/utils/ambientLight', () => ({ nextThemeMode: (mode: string) => mode }));
vi.mock('@/utils/window', () => ({ canToggleFullScreen: () => false, toggleFullScreen: vi.fn() }));
vi.mock('@/utils/event', () => ({
  eventDispatcher: {
    dispatch: (...a: unknown[]) => mockDispatch(...a),
    on: vi.fn(),
    onSync: vi.fn(),
    off: vi.fn(),
    offSync: vi.fn(),
  },
}));

const ViewMenu = (await import('@/app/reader/components/ViewMenu')).default;

describe('ViewMenu furthest page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockConfig = {};
  });
  afterEach(() => cleanup());

  it('shows where the furthest page is, as a percentage', () => {
    mockConfig = { furthest: { epoch: 0, fraction: 0.524, reachedAt: 1 } };
    render(<ViewMenu bookKey='book-1' />);

    expect(screen.getByText('Go to furthest page')).toBeTruthy();
    expect(screen.getByText('52%')).toBeTruthy();
  });

  it('goes to the furthest page on tap', () => {
    mockConfig = { furthest: { epoch: 0, fraction: 0.5, reachedAt: 1 } };
    render(<ViewMenu bookKey='book-1' />);

    fireEvent.click(screen.getByText('Go to furthest page'));

    expect(mockDispatch).toHaveBeenCalledWith('go-to-furthest', { bookKey: 'book-1' });
  });

  it('does nothing when no furthest page has been recorded yet', () => {
    render(<ViewMenu bookKey='book-1' />);

    fireEvent.click(screen.getByText('Go to furthest page'));

    expect(screen.getByText('Nothing recorded yet')).toBeTruthy();
    expect(mockDispatch).not.toHaveBeenCalledWith('go-to-furthest', expect.anything());
  });

  it('resets the furthest page to here from its own button', () => {
    mockConfig = { furthest: { epoch: 0, fraction: 0.9, reachedAt: 1 } };
    render(<ViewMenu bookKey='book-1' />);

    fireEvent.click(screen.getByLabelText('Reset furthest page to here'));

    expect(mockDispatch).toHaveBeenCalledWith('reset-furthest', { bookKey: 'book-1' });
  });
});
