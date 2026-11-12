// The base catalog every set of books is founded with: standard units and the shared account-group
// tree. Group ids are a contract: accounts (including imported ones) reference them, so they never change.
// See design/specs/domain/account-groups.md and units.md.

// =============================================================================
// Standard Units
// =============================================================================

export const UNITS = [
  { code: 'USD', name: 'US Dollar', symbol: '$', unitType: 'FIAT', displayDivisor: 100 },
  { code: 'EUR', name: 'Euro', symbol: '€', unitType: 'FIAT', displayDivisor: 100 },
];

// =============================================================================
// Standard Account Groups (matches specs/web/global/account-groups.md)
// =============================================================================

// Hierarchical account groups
// parentId creates nesting: parent groups contain child groups
// Structure matches specs/web/global/account-groups.md
export const ACCOUNT_GROUPS = [
  // =========== ASSETS (top-level + children) ===========
  { id: 'grp-assets', name: 'Assets', accountType: 'ASSET', parentId: null, displayOrder: 1 },
  
  { id: 'grp-current-assets', name: 'Current Assets', accountType: 'ASSET', parentId: 'grp-assets', displayOrder: 100 },
  { id: 'grp-cash', name: 'Cash', accountType: 'ASSET', parentId: 'grp-current-assets', displayOrder: 101 },
  { id: 'grp-bank', name: 'Bank', accountType: 'ASSET', parentId: 'grp-current-assets', displayOrder: 102 },
  { id: 'grp-private-credit', name: 'Private Credit', accountType: 'ASSET', parentId: 'grp-current-assets', displayOrder: 103 },
  { id: 'grp-reimbursements-asset', name: 'Reimbursements', accountType: 'ASSET', parentId: 'grp-current-assets', displayOrder: 104 },
  { id: 'grp-receivables', name: 'Receivables', accountType: 'ASSET', parentId: 'grp-current-assets', displayOrder: 105 },
  
  { id: 'grp-fixed-assets', name: 'Fixed Assets', accountType: 'ASSET', parentId: 'grp-assets', displayOrder: 110 },
  { id: 'grp-real-property', name: 'Real Property', accountType: 'ASSET', parentId: 'grp-fixed-assets', displayOrder: 111 },
  { id: 'grp-equipment', name: 'Equipment', accountType: 'ASSET', parentId: 'grp-fixed-assets', displayOrder: 112 },
  { id: 'grp-vehicles', name: 'Vehicles', accountType: 'ASSET', parentId: 'grp-fixed-assets', displayOrder: 113 },
  
  { id: 'grp-product', name: 'Product', accountType: 'ASSET', parentId: 'grp-assets', displayOrder: 120 },
  { id: 'grp-inventory', name: 'Inventory', accountType: 'ASSET', parentId: 'grp-product', displayOrder: 121 },
  { id: 'grp-jobs-in-process', name: 'Jobs in Process', accountType: 'ASSET', parentId: 'grp-product', displayOrder: 122 },
  { id: 'grp-work-in-process', name: 'Work in Process', accountType: 'ASSET', parentId: 'grp-product', displayOrder: 123 },
  
  { id: 'grp-other-assets', name: 'Other Assets', accountType: 'ASSET', parentId: 'grp-assets', displayOrder: 190 },
  
  // =========== LIABILITIES (top-level + children) ===========
  { id: 'grp-liabilities', name: 'Liabilities', accountType: 'LIABILITY', parentId: null, displayOrder: 2 },
  
  { id: 'grp-current-liab', name: 'Current Liabilities', accountType: 'LIABILITY', parentId: 'grp-liabilities', displayOrder: 200 },
  { id: 'grp-credit-cards', name: 'Credit Cards', accountType: 'LIABILITY', parentId: 'grp-current-liab', displayOrder: 201 },
  { id: 'grp-accounts-payable', name: 'Accounts Payable', accountType: 'LIABILITY', parentId: 'grp-current-liab', displayOrder: 202 },
  { id: 'grp-payroll-payable', name: 'Payroll Payable', accountType: 'LIABILITY', parentId: 'grp-current-liab', displayOrder: 203 },
  
  { id: 'grp-deposits', name: 'Deposits', accountType: 'LIABILITY', parentId: 'grp-liabilities', displayOrder: 210 },
  
  { id: 'grp-longterm-debt', name: 'Long-term Debt', accountType: 'LIABILITY', parentId: 'grp-liabilities', displayOrder: 220 },
  { id: 'grp-loans', name: 'Loans', accountType: 'LIABILITY', parentId: 'grp-longterm-debt', displayOrder: 221 },
  { id: 'grp-mortgages', name: 'Mortgages', accountType: 'LIABILITY', parentId: 'grp-longterm-debt', displayOrder: 222 },
  
  { id: 'grp-other-liab', name: 'Other Liabilities', accountType: 'LIABILITY', parentId: 'grp-liabilities', displayOrder: 290 },
  
  // =========== EQUITY (top-level + children) ===========
  { id: 'grp-equity', name: 'Equity', accountType: 'EQUITY', parentId: null, displayOrder: 3 },
  
  { id: 'grp-adjustments', name: 'Adjustments', accountType: 'EQUITY', parentId: 'grp-equity', displayOrder: 300 },
  { id: 'grp-member-capital', name: 'Member Capital', accountType: 'EQUITY', parentId: 'grp-equity', displayOrder: 310 },
  { id: 'grp-net-income-alloc', name: 'Net Income Allocations', accountType: 'EQUITY', parentId: 'grp-equity', displayOrder: 320 },
  
  // =========== INCOME (top-level + children) ===========
  { id: 'grp-income', name: 'Income', accountType: 'INCOME', parentId: null, displayOrder: 4 },
  
  { id: 'grp-sales', name: 'Sales', accountType: 'INCOME', parentId: 'grp-income', displayOrder: 400 },
  { id: 'grp-employment', name: 'Employment', accountType: 'INCOME', parentId: 'grp-income', displayOrder: 410 },
  { id: 'grp-reimbursements-income', name: 'Reimbursements', accountType: 'INCOME', parentId: 'grp-income', displayOrder: 420 },
  { id: 'grp-adjustments-income', name: 'Adjustments', accountType: 'INCOME', parentId: 'grp-income', displayOrder: 430 },
  
  // =========== EXPENSES (top-level + children) ===========
  { id: 'grp-expenses', name: 'Expenses', accountType: 'EXPENSE', parentId: null, displayOrder: 5 },
  
  { id: 'grp-fixed-expense', name: 'Fixed', accountType: 'EXPENSE', parentId: 'grp-expenses', displayOrder: 500 },
  { id: 'grp-variable-expense', name: 'Variable', accountType: 'EXPENSE', parentId: 'grp-expenses', displayOrder: 510 },
  { id: 'grp-interest', name: 'Interest', accountType: 'EXPENSE', parentId: 'grp-expenses', displayOrder: 520 },
  { id: 'grp-tax', name: 'Tax', accountType: 'EXPENSE', parentId: 'grp-expenses', displayOrder: 530 },
];
