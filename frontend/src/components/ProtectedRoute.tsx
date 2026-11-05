import React, { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../context/AuthContext";

interface ProtectedRouteProps {
  allowedRoles?: string[];
  children: ReactNode;
}

const ProtectedRoute: React.FC<ProtectedRouteProps> = ({ allowedRoles, children }) => {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="flex flex-col items-center gap-3">
          <div className="w-8 h-8 border-3 border-blue-600 border-t-transparent rounded-full animate-spin" />
          <p className="text-sm text-slate-500 font-medium">Loading…</p>
        </div>
      </div>
    );
  }

  if (!user) return <Navigate to="/login" state={{ from: location }} replace />;

  if (allowedRoles) {
    const userRole = user.role;
    const equivalentRoles =
      userRole === "training" || userRole === "training_manager" || userRole === "compliance_training"
        ? ["training", "training_manager", "compliance_training"]
        : userRole === "workforce" || userRole === "workforce_manager"
        ? ["workforce", "workforce_manager"]
        : [userRole];

    const hasPermission = equivalentRoles.some((r) => allowedRoles.includes(r));
    if (!hasPermission) return <Navigate to="/unauthorized" replace />;
  }

  return <>{children}</>;
};

export default ProtectedRoute;
