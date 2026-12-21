package com.arteam.node.core

import javax.inject.Inject
import org.robolectric.internal.dependency.DependencyResolver
import org.robolectric.pluginapi.Sdk
import org.robolectric.plugins.DefaultSdkProvider

class Android34SdkProvider @Inject constructor(resolver: DependencyResolver) : DefaultSdkProvider(resolver) {
    override fun getSdks(): Collection<Sdk> = super.getSdks().filter { it.apiLevel == 34 }
}
