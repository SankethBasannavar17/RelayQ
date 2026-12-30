package com.relayq;

import com.relayq.config.RelayqProperties;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.EnableConfigurationProperties;

@SpringBootApplication
@EnableConfigurationProperties(RelayqProperties.class)
public class RelayqApplication {

    public static void main(String[] args) {
        SpringApplication.run(RelayqApplication.class, args);
    }
}
