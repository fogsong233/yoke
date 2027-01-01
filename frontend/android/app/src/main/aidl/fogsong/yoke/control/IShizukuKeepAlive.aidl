package fogsong.yoke.control;

interface IShizukuKeepAlive {
    void destroy() = 16777114;
    int grantWriteSecureSettings(String packageName) = 1;
    int enableAccessibilityService(String enabledServicesCsv) = 2;
}
