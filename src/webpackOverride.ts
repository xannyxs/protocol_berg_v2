import { enableTailwind } from '@remotion/tailwind-v4';
import { WebpackOverrideFn } from '@remotion/bundler';

export const webpackOverride: WebpackOverrideFn = (currentConfiguration) => {
  return enableTailwind(currentConfiguration);
};
