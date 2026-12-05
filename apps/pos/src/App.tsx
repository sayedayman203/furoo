import { LoginScreen, OpenShiftScreen, SetupScreen } from './screens/Onboarding';
import { SellScreen } from './screens/Sell';
import { useTill } from './till';

export function App() {
  const { boot, shift } = useTill();
  if (boot === 'loading') return <div className="center-screen muted">…</div>;
  if (boot === 'login') return <LoginScreen />;
  if (boot === 'setup') return <SetupScreen />;
  return shift ? <SellScreen /> : <OpenShiftScreen />;
}
