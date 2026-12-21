import "./walletConnectionChoices.css";

export function WalletConnectionChoices({ onOkxConnect, onOtherWalletConnect, disabled = false }: {
  onOkxConnect: () => void;
  onOtherWalletConnect: () => void;
  disabled?: boolean;
}) {
  return <>
    <button type="button" className="wallet-connect-choice okx" onClick={onOkxConnect} disabled={disabled}>
      <span className="wallet-choice-logo okx" aria-hidden><i /><i /><i /><i /></span>
      <span><strong>OKX Wallet</strong><small>Recommended · extension or OKX DApp browser</small></span>
      <b aria-hidden>→</b>
    </button>
    <button type="button" className="wallet-connect-choice" onClick={onOtherWalletConnect} disabled={disabled}>
      <span className="wallet-choice-logo walletconnect" aria-hidden>◫</span>
      <span><strong>Other wallets</strong><small>WalletConnect, MetaMask, Trust Wallet and Base-compatible wallets</small></span>
      <b aria-hidden>→</b>
    </button>
  </>;
}
