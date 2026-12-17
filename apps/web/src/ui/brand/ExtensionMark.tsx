export function ExtensionMark({ size = 17 }: { readonly size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      data-ex-extension-mark=""
    >
      <path d="M16.8 20.25A9.25 9.25 0 1 1 21.2 12.1c0 2.8-1.74 5.03-4.56 5.03-2.52 0-4.4-.96-6.12-2.73" />
      <path
        d="M9.1 10.55h5.8v2.18a2.9 2.9 0 0 1-5.8 0v-2.18Zm1.02 0V7.98m3.76 2.57V7.98"
        transform="rotate(43 12 12)"
      />
    </svg>
  );
}
