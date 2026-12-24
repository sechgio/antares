import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import LoginScreen from './LoginScreen';

vi.mock('./AntaresScene', () => ({ default: () => null }));

const signIn = vi.hoisted(() => vi.fn());

vi.mock('./AuthContext', () => ({
  useAuth: () => ({
    user: null,
    loading: false,
    error: null,
    signIn,
    signUp: vi.fn(),
    signOut: vi.fn(),
  }),
}));

function mockWideViewport() {
  Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1280 });
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('max-width') ? false : true,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

describe('LoginScreen', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockWideViewport();
    window.localStorage.removeItem('hc_login_appearance_mode');
    document.documentElement.dataset.themeMode = 'dark';
    document.documentElement.classList.remove('theme-light');
    document.documentElement.classList.add('theme-dark');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.removeItem('hc_login_appearance_mode');
    window.localStorage.removeItem('hc_theme_mode');
    document.documentElement.dataset.themeMode = '';
    document.documentElement.classList.remove('theme-light', 'theme-dark');
  });

  it('links each error to the first invalid control and clears it on correction', () => {
    render(<LoginScreen />);
    const submit = screen.getByRole('button', { name: 'Entrar' });
    const email = screen.getByLabelText(/correo/i);
    const password = screen.getByPlaceholderText(/ingresa tu contraseña/i);
    fireEvent.click(submit);
    expect(email).toHaveFocus();
    expect(email).toHaveAccessibleDescription(screen.getByRole('alert').textContent!);
    fireEvent.change(email, { target: { value: 'correo' } });
    expect(email).toHaveAttribute('aria-invalid', 'true');
    fireEvent.change(email, { target: { value: 'a@example.com' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(submit);
    expect(password).toHaveFocus();
    fireEvent.change(password, { target: { value: 'abcdef' } });
    expect(password).not.toHaveAttribute('aria-invalid');
    expect(signIn).not.toHaveBeenCalled();
  });

  it('keeps focus and submits once while waiting, then permits a retry', async () => {
    const request = Promise.withResolvers<{ error: string }>();
    signIn.mockReturnValueOnce(request.promise);
    render(<LoginScreen />);
    const submit = screen.getByRole('button', { name: 'Entrar' });
    fireEvent.change(screen.getByLabelText(/correo/i), { target: { value: 'a@example.com' } });
    fireEvent.change(screen.getByPlaceholderText(/ingresa tu contraseña/i), { target: { value: 'abcdef' } });
    submit.focus();
    fireEvent.click(submit);
    fireEvent.click(submit);
    fireEvent.submit(submit.closest('form')!);
    expect(submit).toHaveFocus();
    expect(submit).toHaveAttribute('aria-busy', 'true');
    expect(signIn).toHaveBeenCalledOnce();
    request.resolve({ error: 'Inténtalo de nuevo' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Inténtalo de nuevo');
    expect(submit).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('offers email and password sign-in without alternate account options or legal links', () => {
    render(<LoginScreen />);

    expect(screen.getByTestId('login-screen')).toBeInTheDocument();
    expect(screen.getByLabelText(/correo/i)).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/ingresa tu contraseña/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^entrar$/i })).toBeInTheDocument();
    expect(screen.queryByText(/google/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/registrarse/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/crear cuenta/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/términos/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/privacidad/i)).not.toBeInTheDocument();
  });

  it('preserves unknown preferences on mount and reports failed writes until retry', () => {
    localStorage.setItem('hc_login_appearance_mode', 'unknown');
    render(<LoginScreen />);
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo leer el tema');
    expect(localStorage.getItem('hc_login_appearance_mode')).toBe('unknown');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
    const button = screen.getByRole('button', { name: /oscuro/i });
    fireEvent.click(button);
    expect(screen.getByRole('alert')).toHaveTextContent('No se pudo guardar el tema');
    fireEvent.click(button);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(localStorage.getItem('hc_login_appearance_mode')).toBe('dark');
  });

  it('starts in light mode and persists the switch to dark mode', () => {
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    render(<LoginScreen />);
    const darkButton = screen.getByRole('button', { name: /oscuro/i });
    const lightButton = screen.getByRole('button', { name: /claro/i });
    expect(darkButton).toBeInTheDocument();
    expect(lightButton).toBeInTheDocument();
    expect(lightButton.getAttribute('aria-pressed')).toBe('true');
    expect(darkButton.getAttribute('aria-pressed')).toBe('false');
    expect(document.documentElement.dataset.themeMode).toBe('light');

    fireEvent.click(darkButton);
    expect(setItemSpy).toHaveBeenCalledWith('hc_login_appearance_mode', 'dark');
    expect(document.documentElement.dataset.themeMode).toBe('dark');
    expect(document.documentElement.classList.contains('theme-dark')).toBe(true);
    expect(document.documentElement.classList.contains('theme-light')).toBe(false);
  });

  it('ignores the global dark theme until the login screen unmounts', () => {
    window.localStorage.setItem('hc_theme_mode', 'dark');
    const { unmount } = render(<LoginScreen />);
    expect(screen.getByRole('button', { name: /claro/i }).getAttribute('aria-pressed')).toBe('true');
    expect(document.documentElement.dataset.themeMode).toBe('light');
    unmount();
    expect(document.documentElement.dataset.themeMode).toBe('dark');
    expect(document.documentElement.classList.contains('theme-dark')).toBe(true);
    expect(document.documentElement.classList.contains('theme-light')).toBe(false);
  });
});
