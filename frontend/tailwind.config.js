import defaultTheme from 'tailwindcss/defaultTheme';

const alpha =
  (cssVar) =>
  ({ opacityValue }) => {
    const amount = Number(opacityValue);
    if (!Number.isFinite(amount)) return `var(${cssVar})`;
    return `color-mix(in srgb, var(${cssVar}) ${Number((amount * 100).toFixed(2))}%, transparent)`;
  };

const densityScaled = Object.fromEntries(
  Object.entries(defaultTheme.spacing).map(([key, value]) => [
    key,
    value === '0px' || value === '1px' ? value : `calc(${value} * var(--app-density-scale, 1))`,
  ]),
);

export default {
  future: { hoverOnlyWhenSupported: true },
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    fontSize: {
      '2xs': 'var(--font-size-2xs)',
      xs: 'var(--font-size-xs)',
      sm: 'var(--font-size-sm)',
      base: 'var(--font-size-base)',
      md: 'var(--font-size-md)',
      lg: 'var(--font-size-lg)',
      xl: 'var(--font-size-xl)',
      '2xl': 'var(--font-size-2xl)',
    },
    fontWeight: {
      normal: 'var(--font-weight-regular)',
      medium: 'var(--font-weight-medium)',
      semibold: 'var(--font-weight-semibold)',
    },
    fontFamily: {
      sans: 'var(--app-interface-font)',
      mono: 'var(--app-code-font)',
    },
    letterSpacing: {
      tight: 'var(--tracking-tight)',
      normal: '0',
      wide: 'var(--tracking-wide)',
      eyebrow: 'var(--tracking-eyebrow)',
    },
    lineHeight: {
      none: 'var(--leading-none)',
      tight: 'var(--leading-tight)',
      snug: 'var(--leading-snug)',
      normal: 'var(--leading-normal)',
      relaxed: 'var(--leading-relaxed)',
    },
    borderRadius: {
      none: '0',
      sm: 'var(--radius-sm)',
      DEFAULT: 'var(--radius-md)',
      md: 'var(--radius-md)',
      lg: 'var(--radius-lg)',
      xl: 'var(--radius-xl)',
      '2xl': 'var(--radius-2xl)',
      full: 'var(--radius-full)',
    },
    boxShadow: {
      none: 'none',
      sm: 'var(--shadow-sm)',
      DEFAULT: 'var(--shadow-sm)',
      md: 'var(--shadow-md)',
      lg: 'var(--shadow-lg)',
      focus: 'var(--shadow-focus)',
    },
    padding: densityScaled,
    gap: densityScaled,
    space: densityScaled,
    extend: {
      colors: {
        paper: { DEFAULT: '#FFFFFF', ink: '#111827' },
        'on-color': '#FFFFFF',
        dark: {
          base: alpha('--bg-base'),
          surface: alpha('--bg-surface'),
          elevated: alpha('--bg-elevated'),
          input: alpha('--bg-input'),
        },
        txt: {
          primary: alpha('--text-primary'),
          secondary: alpha('--text-secondary'),
          muted: alpha('--text-muted'),
          tertiary: alpha('--text-tertiary'),
          'on-accent': alpha('--text-on-accent'),
        },
        accent: {
          primary: alpha('--accent-primary'),
          text: alpha('--accent-text'),
          secondary: alpha('--accent-secondary'),
          blue: alpha('--accent-blue'),
          green: alpha('--accent-green'),
          red: alpha('--accent-red'),
          yellow: alpha('--accent-yellow'),
        },
        bdr: {
          subtle: alpha('--border-subtle'),
          medium: alpha('--border-medium'),
          control: alpha('--border-control'),
          active: alpha('--border-active'),
        },
      },
      zIndex: {
        sticky: 'var(--z-sticky)',
        float: 'var(--z-float)',
        modal: 'var(--z-modal)',
        'modal-raised': 'var(--z-modal-raised)',
        popover: 'var(--z-popover)',
        dropdown: 'var(--z-dropdown)',
        menu: 'var(--z-menu)',
        'menu-raised': 'var(--z-menu-raised)',
        panel: 'var(--z-panel)',
        tutorial: 'var(--z-tutorial)',
        tooltip: 'var(--z-tooltip)',
        drag: 'var(--z-drag)',
        max: 'var(--z-max)',
        confirmation: 'var(--z-confirmation)',
      },
      transitionTimingFunction: {
        spring: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
        smooth: 'cubic-bezier(0.4, 0, 0.2, 1)',
        out: 'cubic-bezier(0.23, 1, 0.32, 1)',
        inout: 'cubic-bezier(0.77, 0, 0.175, 1)',
        drawer: 'cubic-bezier(0.32, 0.72, 0, 1)',
      },
    },
  },
  plugins: [],
};
