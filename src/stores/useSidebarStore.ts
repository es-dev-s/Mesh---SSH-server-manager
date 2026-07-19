import { create } from "zustand";

interface SidebarState {
  isExpanded: boolean;
  transitionReady: boolean;
  toggle: () => void;
  expand: () => void;
  collapse: () => void;
  markHydrated: () => void;
}

export const useSidebarStore = create<SidebarState>((set) => ({
  isExpanded: false,
  transitionReady: false,
  toggle: () => set((state) => ({ isExpanded: !state.isExpanded })),
  expand: () => set({ isExpanded: true }),
  collapse: () => set({ isExpanded: false }),
  markHydrated: () => set({ transitionReady: true }),
}));
