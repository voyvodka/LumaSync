import { Component, type ReactNode } from "react";

interface Props {
  /** The window lies over the whole screen, so one that cannot be used has to go. */
  onCaught: () => void;
  children: ReactNode;
}

/** Leaves a window over the screen clear when its page breaks: a card would cover what is under it. */
export class ClearErrorBoundary extends Component<Props, { hasError: boolean }> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    console.error("[LumaSync] a window over the screen could not be drawn:", error);
    this.props.onCaught();
  }

  render() {
    return this.state.hasError ? null : this.props.children;
  }
}
