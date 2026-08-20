import type { PropsWithChildren } from "react";

import {
  Footer,
  type FooterVariant,
} from "metabase/embedding/components/EmbedFooter.styled";

import EmbeddingFooterS from "./EmbeddingFooter.module.css";

type Props = {
  hasEmbedBranding: boolean;
  variant: FooterVariant;
  isDarkMode?: boolean;
};

export const EmbeddingFooter = ({
  children,
  hasEmbedBranding,
  variant,
  isDarkMode: _isDarkMode,
}: PropsWithChildren<Props>) => {
  return (
    <Footer
      data-testid="embedding-footer"
      className={EmbeddingFooterS.EmbeddingFooter}
      variant={variant}
    >
      {/* EPRISI-BRANDING:HIDE-POWERED-BY:START */}
      {hasEmbedBranding && null}
      {/* EPRISI-BRANDING:HIDE-POWERED-BY:END */}

      {children}
    </Footer>
  );
};
