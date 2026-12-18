# Design Systems & Canonical References

Reference appendix for [`design-taste-frontend`](../SKILL.md). Always check `package.json` with `gwh read` before installing any package.

## A. Official Install Commands

```powershell
# Material Web (Material 3)
npm install @material/web

# Fluent UI React (v9) / Web Components
npm install @fluentui/react-components
npm install @fluentui/web-components @fluentui/tokens

# IBM Carbon
npm install @carbon/react @carbon/styles

# Radix Themes
npm install @radix-ui/themes

# shadcn/ui (owned components — always customize beyond defaults)
npx shadcn@latest init
npx shadcn@latest add button card badge separator input

# Primer CSS / Brand (GitHub)
npm install @primer/css
npm install @primer/react-brand

# Public Sector (GOV.UK / USWDS)
npm install govuk-frontend
npm install uswds

# Atlassian Design System (Atlaskit)
npm install @atlaskit/css-reset @atlaskit/tokens @atlaskit/button @atlaskit/badge @atlaskit/card

# Bootstrap 5.3
npm install bootstrap
```

## B. Canonical Documentation

- **Material 3**: `https://m3.material.io/develop/web` · `https://github.com/material-components/material-web`
- **Fluent 2**: `https://fluent2.microsoft.design/get-started/develop` · `https://github.com/microsoft/fluentui`
- **Carbon**: `https://carbondesignsystem.com/` · `https://github.com/carbon-design-system/carbon`
- **Shopify Polaris**: `https://shopify.dev/docs/api/app-home/web-components`
- **Atlassian**: `https://atlassian.design/get-started/develop`
- **Primer**: `https://primer.style/`
- **GOV.UK / USWDS**: `https://design-system.service.gov.uk/` · `https://designsystem.digital.gov/`
- **Radix / shadcn / Tailwind**: `https://www.radix-ui.com/themes/docs` · `https://ui.shadcn.com/docs` · `https://tailwindcss.com/docs`
- **MDN CSS**: `backdrop-filter`, `prefers-color-scheme`, `prefers-reduced-motion`, CSS Grid, Scroll-driven animations

## C. Frosted-Glass / Web Approximation Skeleton

Apple's Liquid Glass is native to Apple platforms (there is no official `liquid-glass.css`). On the web, label frosted-glass surfaces honestly as approximations and include dark-mode and `prefers-reduced-transparency` fallbacks:

```css
.frosted-glass-approx {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  border-radius: 999px;
  border: 1px solid rgb(255 255 255 / 0.32);
  background: linear-gradient(135deg, rgb(255 255 255 / 0.3), rgb(255 255 255 / 0.08)), rgb(255 255 255 / 0.12);
  backdrop-filter: blur(24px) saturate(180%) contrast(1.05);
  -webkit-backdrop-filter: blur(24px) saturate(180%) contrast(1.05);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.48), 0 18px 60px rgb(0 0 0 / 0.18);
}

@media (prefers-color-scheme: dark) {
  .frosted-glass-approx {
    border-color: rgb(255 255 255 / 0.18);
    background: linear-gradient(135deg, rgb(255 255 255 / 0.16), rgb(255 255 255 / 0.04)), rgb(15 23 42 / 0.42);
  }
}

@media (prefers-reduced-transparency: reduce) {
  .frosted-glass-approx {
    background: rgb(255 255 255 / 0.96);
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
  }
}
```
