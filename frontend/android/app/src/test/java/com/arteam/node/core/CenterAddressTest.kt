package com.arteam.node.core

import com.arteam.node.runtime.http

import org.junit.Assert.*
import org.junit.Test

class CenterAddressTest {
    @Test fun centerOriginIsExactAndPlainHttpIsLimitedToLoopback() {
        assertEquals("https://center.example", CenterAddress.parse("https://CENTER.example:443/workbench")?.origin)
        assertEquals("https://center.example:8443", CenterAddress.parse("https://center.example:8443")?.origin)
        assertEquals("http://127.0.0.1:9800", CenterAddress.parse("http://127.0.0.1:9800/")?.origin)
        for (url in listOf("javascript:alert(1)", "file:///data/local", "http://center.example",
            "http://localhost.other.example", "https://name@center.example", "https://center.example:99999")) {
            assertNull(url, CenterAddress.parse(url))
        }
    }
}
