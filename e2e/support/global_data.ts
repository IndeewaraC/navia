
export class GlobalTestData {
  private static instance: GlobalTestData;
  
  public userEmail: string = '';
  public otpCode: string = '';
  public currentPaymentMethod: {
    alias: string;
    limit: number;
  } | null = null;
  public testSessionToken: string = '';

  private constructor() {
  }

  public static getInstance(): GlobalTestData {
    if (!GlobalTestData.instance) {
      GlobalTestData.instance = new GlobalTestData();
    }
    return GlobalTestData.instance;
  }

  public resetData(): void {
    this.userEmail = '';
    this.otpCode = '';
    this.currentPaymentMethod = null;
    this.testSessionToken = '';
  }

  public readonly validEmails = {
    standard: 'qa+standard@navia.test',
    admin: 'qa+admin@navia.test'
  };

  public readonly securityPayloads = {
    xss: "<script>alert('XSS')</script>",
    sqli: "' OR 1=1 --"
  };
}

export const globalData = GlobalTestData.getInstance();
