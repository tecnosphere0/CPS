import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { Provider } from "react-redux";
import store from "../store";
import { ReactNode } from "react";
import { AuthProvider } from "../context/AuthContext";
import { ConfirmDialogProvider } from "../contexts/ConfirmContext";
import { Toaster } from "sonner";
import IdleSessionManager from "../components/layout/IdleSessionManager";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5,
      gcTime: 1000 * 60 * 15, // 15 minutes
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

interface AppProvidersProps {
  children: ReactNode;
}

const AppProviders = ({ children }: AppProvidersProps) => (
  <Provider store={store}>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <ConfirmDialogProvider>
          {children}
          <IdleSessionManager />
          <Toaster richColors position="top-right" />
        </ConfirmDialogProvider>
      </AuthProvider>
      <ReactQueryDevtools initialIsOpen={false} />
    </QueryClientProvider>
  </Provider>
);

export default AppProviders;
