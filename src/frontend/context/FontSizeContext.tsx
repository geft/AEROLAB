import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';

export type FontSize = 'small' | 'medium' | 'large' | 'xlarge';

export const FONT_SIZES: FontSize[] = ['small', 'medium', 'large', 'xlarge'];

export const FONT_PERCENTAGES: Record<FontSize, number> = {
  small: 75,
  medium: 100,
  large: 125,
  xlarge: 150
};

interface FontSizeContextType {
  fontSize: FontSize;
  setFontSize: (size: FontSize) => void;
  increaseFontSize: () => void;
  decreaseFontSize: () => void;
}

const FontSizeContext = createContext<FontSizeContextType>({
  fontSize: 'medium',
  setFontSize: () => {},
  increaseFontSize: () => {},
  decreaseFontSize: () => {}
});

export const FontSizeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [fontSize, setFontSizeState] = useState<FontSize>(() => {
    try {
      const stored = localStorage.getItem('aerolab_font_size');
      if (stored === 'small' || stored === 'medium' || stored === 'large' || stored === 'xlarge') {
        return stored as FontSize;
      }
      if (stored === 'xxlarge' || stored === 'max') {
        return 'xlarge';
      }
    } catch { /* intentionally ignored: non-fatal */ }
    return 'medium';
  });

  const setFontSize = useCallback((size: FontSize) => {
    // Cap strictly at available sizes
    const validSize = FONT_SIZES.includes(size) ? size : 'xlarge';
    setFontSizeState(validSize);
    try {
      localStorage.setItem('aerolab_font_size', validSize);
    } catch { /* intentionally ignored: non-fatal */ }
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-font-size', validSize);
    }
  }, []);

  const increaseFontSize = useCallback(() => {
    setFontSizeState(prev => {
      const currentIndex = FONT_SIZES.indexOf(prev);
      if (currentIndex < FONT_SIZES.length - 1) {
        const next = FONT_SIZES[currentIndex + 1];
        try { localStorage.setItem('aerolab_font_size', next); } catch { /* intentionally ignored: non-fatal */ }
        return next;
      }
      return prev;
    });
  }, []);

  const decreaseFontSize = useCallback(() => {
    setFontSizeState(prev => {
      const currentIndex = FONT_SIZES.indexOf(prev);
      if (currentIndex > 0) {
        const next = FONT_SIZES[currentIndex - 1];
        try { localStorage.setItem('aerolab_font_size', next); } catch { /* intentionally ignored: non-fatal */ }
        return next;
      }
      return prev;
    });
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-font-size', fontSize);
    }
  }, [fontSize]);

  const value = useMemo(
    () => ({ fontSize, setFontSize, increaseFontSize, decreaseFontSize }),
    [fontSize, setFontSize, increaseFontSize, decreaseFontSize]
  );

  return (
    <FontSizeContext.Provider value={value}>
      {children}
    </FontSizeContext.Provider>
  );
};

export const useFontSize = (): FontSizeContextType => {
  return useContext(FontSizeContext);
};
