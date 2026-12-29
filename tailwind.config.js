/** @type {import('tailwindcss').Config} */
// Semantic colour tokens: values are RGB channels defined in src/ui/index.css
// (dark on :root / html[data-theme="dark"], light on html[data-theme="light"]).
// The `<alpha-value>` placeholder keeps opacity modifiers working (bg-card/50).
const token = (name) => `rgb(var(--${name}) / <alpha-value>)`;

module.exports = {
  content: [
    './index.html',
    './src/ui/**/*.{js,ts,jsx,tsx}',
  ],
  darkMode: ['selector', '[data-theme="dark"]'],
  theme: {
    extend: {
      // `shadow-card`: soft lift in light, none in dark (value from --card-shadow in index.css).
      boxShadow: { card: 'var(--card-shadow)' },
      colors: {
        // surfaces
        background: token('background'),
        card: token('card'),
        popover: token('popover'),
        muted: token('muted'),
        accent: token('accent'),
        // Translucent in dark (alpha 0.04 from index.css), solid off-white in light. No <alpha-value>: no bg-field/50 use.
        field: 'rgb(var(--field) / var(--field-alpha, 1))',
        'secondary-hover': token('secondary-hover'),
        // lines
        border: token('border'),
        input: token('input'),
        'border-strong': token('border-strong'),
        // text
        foreground: token('foreground'),
        'muted-foreground': token('muted-foreground'),
        'subtle-foreground': token('subtle-foreground'),
        // brand + status
        primary: {
          DEFAULT: token('primary'),
          hover: token('primary-hover'),
          foreground: token('primary-foreground'),
        },
        destructive: {
          DEFAULT: token('destructive'),
          foreground: token('destructive-foreground'),
        },
        success: token('success'),
        warning: token('warning'),
        info: token('info'),
        ring: token('ring'),
        // app frame
        sidebar: token('sidebar'),
        'sidebar-hover': token('sidebar-hover'),
        'sidebar-selected': token('sidebar-selected'),
        'sidebar-active': token('sidebar-active'),
        'sidebar-foreground': token('sidebar-foreground'),
        'sidebar-active-foreground': token('sidebar-active-foreground'),
        // chat bubbles (Zalo: incoming white / outgoing #e5f1ff in light)
        'bubble-in': token('bubble-in'),
        'bubble-out': token('bubble-out'),
        'bubble-in-border': token('bubble-in-border'),
        'bubble-out-border': token('bubble-out-border'),
        // active / selected row (Zalo: B15 #e5f1ff in light). Keep after muted/accent so hover:bg-selected wins.
        selected: token('selected'),
        // legacy brand colours still referenced by a few components
        zalo: {
          blue: '#0068ff',
          'blue-dark': '#0052cc',
          'blue-light': '#e8f4ff',
        },
      },
      borderColor: {
        DEFAULT: token('border'),
      },
      ringColor: {
        DEFAULT: token('ring'),
      },
      // Motion curves from index.css :root (ui-motion section 2). Do not override the built-in ease-out.
      transitionTimingFunction: {
        snappy: 'var(--ease-out)',
        drawer: 'var(--ease-drawer)',
        'in-out-strong': 'var(--ease-in-out)',
      },
      fontFamily: {
        // index.css :root --app-font-family (the system stack, a chosen font in front: lib/app/appFont)
        sans: ['var(--app-font-family)'],
      },
      // Small text scale: the key is the px size at the default 16 px root, the value is rem so the
      // text follows the font size setting (font-size only, no line-height, like text-[11px] used to).
      // Write text-11, never text-[11px]. Keep this key list equal to TEXT_SIZE_TOKENS in lib/app/uiScale.ts.
      fontSize: {
        '6': '0.375rem',
        '7': '0.4375rem',
        '8': '0.5rem',
        '9': '0.5625rem',
        '10': '0.625rem',
        '10.5': '0.65625rem',
        '11': '0.6875rem',
        '11.5': '0.71875rem',
        '12': '0.75rem',
        '13': '0.8125rem',
        '14': '0.875rem',
        '15': '0.9375rem',
      },
    },
  },
  plugins: [],
};
