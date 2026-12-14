import { create } from 'zustand';

interface ComputerUseState {
  active: boolean;
  image: string;
  error: string;
  setActive: (active: boolean) => void;
  setImage: (image: string) => void;
  setError: (error: string) => void;
}

export const useComputer = create<ComputerUseState>((set) => ({
  active: false,
  image: '',
  error: '',
  setActive: (active) => set({ active }),
  setImage: (image) => set({ image }),
  setError: (error) => set({ error }),
}));
