export default function Wordmark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 242 50" className={className} fill="currentColor" role="img" aria-label="AcroChat">
      <path
        fillRule="evenodd"
        d="M0 44 14 5Q15 2 18 2H29Q32 2 33 5L47 44H35L32 36H15L12 44ZM15 16Q15 12 19 12H28Q32 12 32 16V22Q32 26 28 26H23L17 31V26Q15 26 15 22Z"
      />
      <text
        x="46"
        y="44"
        fontFamily="Atkinson Hyperlegible Next, sans-serif"
        fontWeight="800"
        fontSize="52"
        letterSpacing="-2"
        textLength="192"
        lengthAdjust="spacingAndGlyphs"
      >
        croChat
      </text>
    </svg>
  )
}
