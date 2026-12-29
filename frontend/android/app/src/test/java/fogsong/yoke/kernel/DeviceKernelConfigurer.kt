package fogsong.yoke.kernel

import org.robolectric.annotation.Config
import org.robolectric.config.AndroidConfigurer
import org.robolectric.internal.bytecode.InstrumentationConfiguration
import org.robolectric.internal.bytecode.ShadowProviders

class DeviceKernelConfigurer(providers: ShadowProviders) : AndroidConfigurer(providers) {
    override fun withConfig(builder: InstrumentationConfiguration.Builder, config: Config) {
        super.withConfig(builder, config)
        // A JVM native library belongs to one loader. Share only the stateless JNI entry point.
        builder.doNotAcquireClass(DeviceKernel::class.java)
    }
}
