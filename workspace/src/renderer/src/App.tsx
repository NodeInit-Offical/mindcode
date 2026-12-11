import { ErrorBoundary } from "./shell/ErrorBoundary";
import Shell from "./shell/Shell";

export default function App() {
    return (
        <ErrorBoundary>
            <Shell />
        </ErrorBoundary>
    );
}
