import React from 'react';

interface Props {
    children: React.ReactNode;
}

interface State {
    hasError: boolean;
    errorMessage: string;
}

export class ErrorBoundary extends React.Component<Props, State> {
    constructor(props: Props) {
        super(props);
        this.state = { hasError: false, errorMessage: '' };
    }

    static getDerivedStateFromError(error: Error): State {
        return {
            hasError: true,
            errorMessage: error.message || 'Unexpected rendering error',
        };
    }

    override componentDidCatch(error: Error, info: React.ErrorInfo): void {
        console.error('[Nexus Command] UI ErrorBoundary caught:', error, info);
    }

    override render(): React.ReactNode {
        if (this.state.hasError) {
            return (
                <div className="empty-state" style={{ margin: 'var(--space-2xl) auto', maxWidth: '520px' }}>
                    <div className="empty-state__icon">⚠️</div>
                    <div className="empty-state__title">Something went wrong loading this view</div>
                    <div className="empty-state__text">{this.state.errorMessage}</div>
                    <button
                        className="btn btn--primary btn--sm"
                        style={{ marginTop: 'var(--space-md)' }}
                        onClick={() => this.setState({ hasError: false, errorMessage: '' })}
                    >
                        Retry View
                    </button>
                </div>
            );
        }
        return this.props.children;
    }
}
