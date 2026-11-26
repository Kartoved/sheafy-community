import React, { Component, ErrorInfo, ReactNode } from "react";
import { descriptorPrimitiveTampered } from "./utils/restoreNativeGlobals";

interface Props {
  children?: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  componentStack: string | null;
}

export class AppErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
    componentStack: null,
  };

  public static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    // The componentStack names the React component tree path down to the failing
    // component — decisive for telling our-code recursion from an external one.
    console.error("Uncaught error:", error, errorInfo);
    this.setState({ componentStack: errorInfo.componentStack ?? null });
  }

  public render() {
    if (this.state.hasError) {
      const pre: React.CSSProperties = {
        background: 'rgba(255,0,0,0.1)', padding: '16px', borderRadius: '8px',
        overflowX: 'auto', whiteSpace: 'pre-wrap', fontSize: '12px', lineHeight: 1.5,
      };
      // A self-recursing Object.getOwnPropertyDescriptor (anti-fingerprint
      // extension) blows the stack during heavy renders. If the primitive is
      // still tampered, tell the user it's an extension, not our app.
      const extensionLikely =
        descriptorPrimitiveTampered() &&
        /maximum call stack|getownpropertydescriptor/i.test(this.state.error?.stack ?? this.state.error?.message ?? '');

      return (
        <div style={{ padding: 20, color: 'white', maxWidth: '800px', margin: '0 auto' }}>
          <h1 style={{ color: '#f87171' }}>Критическая ошибка React</h1>
          {extensionLikely && (
            <div style={{ background: 'rgba(250,204,21,0.12)', border: '1px solid rgba(250,204,21,0.4)', borderRadius: '8px', padding: '14px 16px', marginBottom: '16px', lineHeight: 1.5 }}>
              <strong>Похоже, виновато расширение браузера.</strong> Одно из ваших
              расширений (анти-фингерпринт / подмена User-Agent) заменило системную
              функцию браузера сломанной версией, и она зациклилась. Это не ошибка
              приложения. Попробуйте отключить такие расширения и перезагрузить
              страницу.
            </div>
          )}
          <p>В компонентах произошла ошибка рендеринга. Вот сырой трейс для ИИ:</p>
          <pre style={pre}>{this.state.error?.toString()}</pre>

          <p style={{ marginTop: 16, fontWeight: 600 }}>Дерево компонентов (где упало):</p>
          <pre style={pre}>{this.state.componentStack ?? '— нет данных —'}</pre>

          <p style={{ marginTop: 16, fontWeight: 600 }}>Полный стек ошибки:</p>
          <pre style={pre}>{this.state.error?.stack ?? '— нет данных —'}</pre>
        </div>
      );
    }

    return this.props.children;
  }
}
