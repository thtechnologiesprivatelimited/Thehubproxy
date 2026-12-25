import type { ComponentType } from 'react';
import CrateReturnsScreen from './crateReturns/CrateReturnsScreen';
import DispatchScreen from './dispatch/DispatchScreen';
import GradingScreen from './grading/GradingScreen';
import PackingScreen from './packing/PackingScreen';
import PurchasesScreen from './purchases/PurchasesScreen';
import ReturnsScreen from './returns/ReturnsScreen';
import SegregationScreen from './segregation/SegregationScreen';
import StockCountScreen from './stockCount/StockCountScreen';
import StockInScreen from './stockIn/StockInScreen';
import GatePassScreen from './gatePass/GatePassScreen';

/** Route target per feature key; register new features here alongside registry.ts. */
export const FEATURE_SCREENS: Record<string, ComponentType> = {
  purchases: PurchasesScreen,
  stockIn: StockInScreen,
  gatePass: GatePassScreen,
  stockCount: StockCountScreen,
  grading: GradingScreen,
  packing: PackingScreen,
  dispatch: DispatchScreen,
  crateReturns: CrateReturnsScreen,
  returns: ReturnsScreen,
  seg: SegregationScreen,
};
